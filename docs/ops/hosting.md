# Hosting the relay on Railway (testnet)

Written 2026-12-20. Decision: D-094. Everything here is **testnet only**. No value of any secret is written in this file, only the names.

## What exists

| Thing | Name / value |
|---|---|
| Project | `hiy-relay` (id `fd319b4b-461d-4fd0-bdef-acf21c7b4d9f`), in the workspace "davedumto's Projects" |
| Environment | `production` (Railway's default name; it is still testnet) |
| Service | `relay`, one replica, no add-ons, no databases |
| Volume | `relay-volume`, mounted at `/data` (holds `relay.sqlite` and `backups/`) |
| Address | `https://relay-production-46f25af5.up.railway.app` (Railway's own domain, no custom domain) |
| Health check | `GET /health` returns `200 {"status":"ok"}` only when the database answers and the chain RPC answers (3 second limit); otherwise `503 {"status":"starting"}`. Railway does not switch traffic to a new deployment until it answers 200 (timeout 60 seconds) |

Other Railway projects were not touched. Billing, plan, team and account settings were not touched.

### Variables (names only)

- Secrets: `RELAY_SOURCE_SECRET`, `RELAY_ATTESTER_SECRET`, `RELAY_SENDER_SECRETS` (comma separated list). Copied from the gitignored `relay/.env`. Testnet keys only.
- Settings: `NODE_ENV` (`production`), `HIY_NETWORK` (`testnet`), `HOST` (`0.0.0.0`), `TRUST_PROXY` (`true`), `HIY_DB_PATH` (`/data/relay.sqlite`), `LOG_LEVEL`, `FAUCET_ENABLED`, `HORIZON_URL`, `SOROBAN_RPC_URL`, `USDC_ISSUER`, `BACKUP_EVERY_HOURS` (6), `BACKUP_DIR` (`/data/backups`), `BACKUP_KEEP` (4).
- Supplied by Railway: `PORT` and the `RAILWAY_*` ones.

Production mode (D-095): the relay has no App Attest gate and no development switch any more. `NODE_ENV=production` hides internals in error answers and refuses the development one-time-code sender. The test-money faucet exists only because `HIY_NETWORK=testnet` is set. Requests are protected by signatures, rate limits and daily caps, and the relay holds testnet funds only. Phone number claims are off: no SMS provider, so `/v1/phone/*` answers 503.

### Cost-relevant choices

One replica, no database or add-on service, one volume (billed by what it stores; capped at 5000 MB), a small Node image (`node:24-bookworm-slim`).

### Service settings as code

Railway's `railway.json` (Config as Code) is deprecated, and checking showed Railway was **not** reading it: the service had no health check path until it was set through Infrastructure as Code. The settings now live in `ops/railway/.railway/railway.ts` (health check path `/health`, timeout 60 seconds, 1 replica, the volume at `/data`; variables are left unmanaged so secrets stay on Railway). `railway status --json` shows `healthcheckPath = /health`, and `railway config plan` says the configuration is up to date. To change it: copy the staged folder, `npm install railway` there, edit `.railway/railway.ts`, `railway config plan`, `railway config apply`. Do not upload `node_modules` with a deploy (remove it and `package*.json` first). The restart policy is Railway's default.

## Use it

Install the Railway CLI and run `railway login` (browser). Then:

    railway whoami
    railway status            # from the staging directory below, which is linked to the project

The Mac app uses the hosted relay by default. To use a local relay: `defaults write app.hiy.mac HIYRelayURL http://127.0.0.1:8787` (delete the key to go back). The hosted database starts empty and is separate from any local one, so a wallet made against a local relay is unknown to it; make a new wallet.

Do not run a local relay and the hosted one with the same `RELAY_SOURCE_SECRET` at the same time: they would fight over one account's sequence number.

## Redeploy

The project is deployed from a clean copy of the relay, not from the repo, so `.env`, `node_modules` and databases are never uploaded.

    ops/railway/stage.sh /some/dir           # copies relay/, contracts/deployments, the Dockerfile and .railway/railway.ts; refuses if anything looks like a Stellar secret key
    cd /some/empty/dir
    railway link --project hiy-relay         # once per directory
    railway up --ci --service relay          # builds and deploys, waits for the result
    curl https://relay-production-46f25af5.up.railway.app/health

To restart the same build: `railway redeploy --service relay -y`. Logs: `railway logs --service relay`. Data on the volume survives a redeploy (checked: `npm run e2e:persist` with `HIY_RELAY_URL` and `HIY_REDEPLOY_CMD` set).

Live checks against the hosted relay (they spend testnet funds only): `HIY_RELAY_URL=<url> npm run e2e:hiyve`, `e2e:asks`, `e2e:voice`, `e2e:persist` from `relay/`.

## A wallet the relay does not know

The hosted database starts empty, so a wallet made against another relay (or after a wipe) is unknown to it. The Mac app does not ask for a new wallet. On launch, for a wallet that exists on the Mac and on chain, it (1) tells the relay the wallet exists (the same idempotent call a send makes; no Touch ID, no transaction), (2) asks for the wallet's tag, and (3) if the relay has none but this Mac remembers one, asks for Touch ID once and reserves it again. A tag someone else took meanwhile is dropped and the tag step is offered again; the wallet stays the same. Offline or a cancelled Touch ID changes nothing and the next launch tries again. `npm run wallet:status -- C... <relay url>` prints the chain balance and the relay's tag for a wallet.

## Rotate a secret

1. Make the new testnet value (never paste it into chat or a file in the repo).
2. `printf %s "$NEW" | railway variable set RELAY_SENDER_SECRETS --stdin --service relay` (same for another name). This triggers a redeploy.
3. Update the local `relay/.env` to match, or the two will disagree.
4. Rotating `RELAY_SOURCE_SECRET` means the new account needs funding (testnet friendbot) and the USDC it held is gone with the old one. Rotating `RELAY_ATTESTER_SECRET` changes the escrow's attester, so the escrow must be redeployed too; hiys waiting in escrow under the old one cannot be claimed. Rotating `RELAY_SENDER_SECRETS`: each new account must exist and be funded (`npm run setup:senders`).
5. Check `/health` and the logs.

## Backups and restore

**The restore steps below are UNTESTED.** Restore is left until an SSH key is registered on the account. Only the backup writing is tested.

The relay copies its database to `/data/backups/relay-<timestamp>.sqlite` at each start and every 6 hours, keeping the newest 4. The log says "database backed up" each time.

Getting a copy off the volume, or putting one back, needs one of:
- the Railway dashboard (project, relay-volume), or
- the CLI over SSH, which needs an SSH key registered on the Railway account (`railway ssh keys add`; this is an account setting, so it was **not done** and the CLI route is UNVERIFIED): `railway ssh --service relay`, then copy a backup over the live file.

To restore: stop writes (`railway down --service relay`), put the chosen backup at `/data/relay.sqlite`, delete `/data/relay.sqlite-wal` and `-shm` if present, redeploy, then check `/health` and sign in. Restoring loses everything after the backup was taken. 

## Tear it all down

1. Decide whether you need the data; if so take a backup first.
2. `railway delete --project hiy-relay` (asks to confirm), or Dashboard, project, Settings, Delete project. That removes the service, the volume and the domain. It is permanent.
3. Remove the local link: delete the staging directory.
4. The testnet accounts keep existing on the testnet; nothing to clean there. If the keys were rotated for this, retire them.

## Known limits

- Testnet only. A real network is a separate decision (D-095).
- No SMS provider, so phone number claims are off.
- Single replica, single volume: a redeploy has a short gap, and the data lives in one place (hence the backups).
