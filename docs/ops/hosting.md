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
| Health check | `GET /health` returns `200 {"status":"ok"}` |

Other Railway projects were not touched. Billing, plan, team and account settings were not touched.

### Variables (names only)

- Secrets: `RELAY_SOURCE_SECRET`, `RELAY_ATTESTER_SECRET`, `RELAY_SENDER_SECRETS` (comma separated list). Copied from the gitignored `relay/.env`. Testnet keys only.
- Settings: `NODE_ENV` (`development`), `HIY_DEV_SKIP_ATTEST` (`true`), `HOST` (`0.0.0.0`), `TRUST_PROXY` (`true`), `HIY_DB_PATH` (`/data/relay.sqlite`), `LOG_LEVEL`, `FAUCET_ENABLED`, `HORIZON_URL`, `SOROBAN_RPC_URL`, `USDC_ISSUER`, `BACKUP_EVERY_HOURS` (6), `BACKUP_DIR` (`/data/backups`), `BACKUP_KEEP` (4).
- Supplied by Railway: `PORT` and the `RAILWAY_*` ones.

Why `NODE_ENV=development`: see D-094. The attestation check is a stub that rejects everything in production, and the faucet is off in production. Consequence: anyone who finds the URL can call the relay without attestation, limited by signed requests, rate limits and daily caps, and it only holds testnet funds. The dev one-time code is off, so a hiy sent to a phone number cannot be claimed until an SMS provider exists.

### Cost-relevant choices

One replica, no database or add-on service, one volume (billed by what it stores; the cap shown was 5000 MB), restart on failure at most 5 times, a small Node image (`node:24-bookworm-slim`). Build files: `ops/railway/Dockerfile`, `ops/railway/railway.json`, `ops/railway/stage.sh`. UNVERIFIED: whether Railway still reads `railway.json` now that Config-as-Code is marked deprecated (its notice gave 2026-12-01). The service deployed and answers health either way; if the health check setting matters, set it in the dashboard (service, Settings, Healthcheck path `/health`).

## Use it

Install the Railway CLI and run `railway login` (browser). Then:

    railway whoami
    railway status            # from the staging directory below, which is linked to the project

The Mac app uses the hosted relay by default. To use a local relay: `defaults write app.hiy.mac HIYRelayURL http://127.0.0.1:8787` (delete the key to go back). The hosted database starts empty and is separate from any local one, so a wallet made against a local relay is unknown to it; make a new wallet.

Do not run a local relay and the hosted one with the same `RELAY_SOURCE_SECRET` at the same time: they would fight over one account's sequence number.

## Redeploy

The project is deployed from a clean copy of the relay, not from the repo, so `.env`, `node_modules` and databases are never uploaded.

    ops/railway/stage.sh /some/empty/dir     # copies relay/ and contracts/deployments, refuses if anything looks like a Stellar secret key
    cd /some/empty/dir
    railway link --project hiy-relay         # once per directory
    railway up --ci --service relay          # builds and deploys, waits for the result
    curl https://relay-production-46f25af5.up.railway.app/health

To restart the same build: `railway redeploy --service relay -y`. Logs: `railway logs --service relay`. Data on the volume survives a redeploy (checked: `npm run e2e:persist` with `HIY_RELAY_URL` and `HIY_REDEPLOY_CMD` set).

Live checks against the hosted relay (they spend testnet funds only): `HIY_RELAY_URL=<url> npm run e2e:hiyve`, `e2e:asks`, `e2e:voice`, `e2e:persist` from `relay/`.

## Rotate a secret

1. Make the new testnet value (never paste it into chat or a file in the repo).
2. `printf %s "$NEW" | railway variable set RELAY_SENDER_SECRETS --stdin --service relay` (same for another name). This triggers a redeploy.
3. Update the local `relay/.env` to match, or the two will disagree.
4. Rotating `RELAY_SOURCE_SECRET` means the new account needs funding (testnet friendbot) and the USDC it held is gone with the old one. Rotating `RELAY_ATTESTER_SECRET` changes the escrow's attester, so the escrow must be redeployed too; hiys waiting in escrow under the old one cannot be claimed. Rotating `RELAY_SENDER_SECRETS`: each new account must exist and be funded (`npm run setup:senders`).
5. Check `/health` and the logs.

## Backups and restore

The relay copies its database to `/data/backups/relay-<timestamp>.sqlite` at each start and every 6 hours, keeping the newest 4. The log says "database backed up" each time.

Getting a copy off the volume, or putting one back, needs one of:
- the Railway dashboard (project, relay-volume), or
- the CLI over SSH, which needs an SSH key registered on the Railway account (`railway ssh keys add`; this is an account setting, so it was **not done** and the CLI route is UNVERIFIED): `railway ssh --service relay`, then copy a backup over the live file.

To restore: stop writes (`railway down --service relay`), put the chosen backup at `/data/relay.sqlite`, delete `/data/relay.sqlite-wal` and `-shm` if present, redeploy, then check `/health` and sign in. Restoring loses everything after the backup was taken. A restore has not been rehearsed (UNVERIFIED); the backup writing itself is covered by tests.

## Tear it all down

1. Decide whether you need the data; if so take a backup first.
2. `railway delete --project hiy-relay` (asks to confirm), or Dashboard, project, Settings, Delete project. That removes the service, the volume and the domain. It is permanent.
3. Remove the local link: delete the staging directory.
4. The testnet accounts keep existing on the testnet; nothing to clean there. If the keys were rotated for this, retire them.

## Known limits

- Dev switches are on (above). Not for mainnet.
- No SMS provider, so phone number claims are off.
- Single replica, single volume: a redeploy has a short gap, and the data lives in one place (hence the backups).
