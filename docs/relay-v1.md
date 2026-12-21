# Relay v1 API

The HTTP contract between the clients and the relay (`relay/src/server`). Today the client is the Mac app (`HiyStellar/RelayClient.swift`); the web app will use the same contract (D-067). Updated 19 Dec 2026: see D-065 and PLATFORMS.md. Both sides test against the same sample bodies in `docs/vectors/relay-v1/*.json`. Testnet only.

Decisions behind it: D-002 (the relay is the transaction source and fee payer), D-010 (the client builds the digest), D-021 (prepare / submit), D-022 (the client checks what it signs).

## Trust model

The relay builds and pays for every transaction. It never holds a user key and never signs an authorization entry. The client treats the entry the relay returns as untrusted input and runs `InvocationGuard` on it before the passkey signs (D-022). The relay in turn treats the signed entry as untrusted: it only accepts one that equals the entry it prepared, except for the signature and the expiration ledger.

## Conventions

| Thing | Format |
|---|---|
| Transport | HTTPS, JSON bodies, `Content-Type: application/json` |
| Amounts | USDC base units as a **string of an integer** (`"25000000"` = 2.5 USDC, 7 decimals). Never a JSON number. Range 1 to 2^63-1 for a transfer |
| Binary values (`credentialId`, `publicKey`) | lowercase hex. `publicKey` is the 65-byte uncompressed P-256 point (`04...`), 130 characters |
| Addresses | `G...` accounts and `C...` contracts, 56 characters |
| Transaction hashes | 64 lowercase hex characters |
| XDR | base64 of the XDR bytes |
| Identifiers (`idempotencyKey`, `preparedId`) | 1 to 128 characters of `[A-Za-z0-9._:-]`, the first one a letter or digit |
| Unknown request fields | rejected (`invalid_request`) |

## Authentication

There is no App Attest gate (D-095). Every `/v1` request is limited per client IP, and each call that acts on an account is signed or limited per account (see the endpoints below).

## Endpoints

### `POST /v1/accounts/predict`

The `C...` address the factory creates for this passkey. No transaction, no state.

```
request   { "credentialId": "<hex>", "publicKey": "<hex 65 bytes>" }
response  { "address": "C..." }
```

The address is a function of the signer set and a fixed salt of 0, so the same passkey always predicts the same address. It is computed by simulating `predict_address` on the factory, which calls the verifier contract (the verifier must be deployed).

### `POST /v1/accounts/deploy`

Deploy the account through the factory. The factory is the only contract this endpoint ever calls. Idempotent on `idempotencyKey`.

```
request   { "credentialId", "publicKey", "idempotencyKey" }
response  { "address": "C...", "txHash": "<64 hex>" | null }
```

Replaying the same key with the same body returns the same answer without a second transaction. The same key with a different body is `409 conflict`. If the address already exists on chain (deployed under another key, or by an earlier attempt that did not finish storing its answer), the endpoint answers with that address and the original deploy hash if the relay knows it, otherwise `txHash` is `null`; it sends no transaction. The account is recorded either way, so it can be used as a transfer source. A deploy that does not confirm within the poll window is `502 network_error` naming the transaction; retry with the same key.

### `POST /v1/hiys/prepare`

Build a SAC `transfer(from, to, amount)` with the relay as source, simulate it in recording mode, and return the one authorization entry the account has to sign.

```
request   { "from": "C...", "to": "G... or C...", "amount": "<base units>", "idempotencyKey", "askId"? }
response  { "preparedId", "authEntryXdr", "latestLedger": <u32>, "networkPassphrase" }
```

- `from` must be a smart account the factory deployed (policy below). `to` is any `G...` or `C...` address; the relay adds no rule about it. A recipient without a USDC trustline fails the simulation (`422 simulation_failed`, `cause` says so).
- The entry is v2 address credentials (D-018). It has no signature and carries the nonce that recording chose.
- `latestLedger` is the ledger of the simulation. The client picks `signatureExpirationLedger` from it (the app uses `latestLedger + 100`).
- `preparedId` is opaque to the client (the relay generates it).
- Idempotent: the same key with the same body returns the same `preparedId` and entry, with the same nonce, from one simulation. A different body is `409 conflict`. After the 15 minutes a replay still returns the stored answer, but `/submit` is `410 expired`: prepare again with a new key.
- The relay checks the entry it got back from the simulation before storing it: v2 credentials for `from`, a single root call `transfer(from, to, amount)` on the USDC SAC, no sub-invocations (`403 policy_denied` otherwise).

### `POST /v1/hiys/submit`

```
request   { "preparedId", "signedAuthEntryXdr", "signatureExpirationLedger": <u32> }
response  { "txHash": "<64 hex>", "status": "success" | "pending" }
```

In order, the relay:

1. loads the prepared transfer (`404 not_found`) and refuses a closed one (`409 conflict`, see the three-strike rule below);
2. checks that it is not older than 15 minutes (`410 expired`), then checks the signed entry equals the stored entry in everything except the credentials `signature` and `signatureExpirationLedger` (`422 entry_mismatch`), and that the expiration is still in the future (`422 expired_signature`);
3. rebuilds the transaction with the signed entry and re-simulates it in **enforcing** mode, which runs the account's `__check_auth` (`422 simulation_failed`, with `cause`);
4. signs as the source account, submits, and polls `getTransaction` for up to 30 seconds;
5. stores the result.

`status` is `success` when the transaction was confirmed within the poll window and `pending` when it was submitted but not yet confirmed (poll `GET /v1/hiys/:preparedId`). A transaction that fails on chain answers `422 transaction_failed` and the stored status is `failed`.

A rejection before anything is sent (`entry_mismatch`, `expired_signature`, `simulation_failed`, `invalid_request`, `network_error`) does not use up the prepared transfer by itself: its status stays `prepared` and the nonce is unspent, so a corrected signature can be submitted until the 15 minutes pass. The transfer becomes `pending` the moment the network accepts the transaction, before the relay starts polling, and the hash is stored then.

**Three-strike rule (D-028).** A prepared transfer survives two rejected submits. A rejected submit is one where the client sent something wrong: `entry_mismatch`, `expired_signature`, `simulation_failed`, or an entry that cannot be decoded or whose expiration differs from `signatureExpirationLedger` (`invalid_request`). The third closes the transfer: that response carries its own code and status (for example `422 simulation_failed`) with a note that the transfer is closed, and from then on the status is `rejected`. Every later submit for that `preparedId` is `409 conflict`, whatever it carries, even a valid signature, and the relay makes no chain call for it. Not counted: `network_error` (the relay or the network failed), `rate_limited`, `not_found`, `expired`, `conflict`, a request that fails validation before it reaches the transfer, and anything after the transaction was sent. The count is stored, so a restart does not reset it. A closed transfer never reopens; `POST /v1/hiys/prepare` with a new `idempotencyKey` makes a new one (the old key still returns the stored, closed transfer).

All transactions go out from the relay's one source account, so they are sent one at a time and each is awaited until it is confirmed (or the poll window ends): throughput is about one transaction per ledger. Sender accounts would lift that; not needed for testnet.

Idempotent: submitting the same `preparedId` again with the same signed entry returns the stored result and never sends a second transaction (also after the 15 minutes). A different signed entry for a prepared transfer that was already submitted is `409 conflict`. Two submits for one `preparedId` at the same moment are queued; the second sees the first one's result.

- `askId` (optional, D-077) makes this hiy the payment of an ask. The relay checks the ask exists (`404`), is open (`409`), was made to `from` (`403`), was made by `to` (`403`) and has exactly this amount (`403`). Only one hiy at a time can carry an ask (`409`). The ask turns `paid` only when this hiy is final on chain with the same payer, asker and amount.

### `GET /v1/hiys/:preparedId`

```
response  { "preparedId", "status": "prepared" | "pending" | "success" | "failed" | "rejected",
            "txHash": "<64 hex>" | null,
            "error"?: { "code", "message", "cause"? } }     // present when status is failed or rejected
```

`failed` means the transaction was sent and failed on chain (`error.code` is `transaction_failed`, `txHash` is set). `rejected` means the transfer was closed by the three-strike rule: nothing was sent, `txHash` is `null`, and `error` is the last rejection (its own `code`, for example `entry_mismatch`). A `rejected` transfer is never `410 expired`: it stays `rejected`. A `pending` transfer is looked up on the network on each call and the answer is stored once it is final; a final answer is served from storage. A transfer that was prepared and never sent is `410 expired` after the 15 minutes.

## Sessions and asks (D-077, D-078)

A session is one Touch ID signature turned into a 24-hour bearer token. It covers actions that move no money. Money still needs its own signature.

```
POST   /v1/session        signed request, action "session.open", subject "session" (same fields as tags)  ->  { "token": "<64 hex>", "expiresAt": <unix s> }
DELETE /v1/session        Authorization: Bearer <token>                                                   ->  {}
POST   /v1/asks           Bearer. { "to": "C...", "amount", "reason"?, "idempotencyKey" }                 ->  ask
GET    /v1/asks?since=N   Bearer. asks the wallet made or was asked, changed since N (unix s)             ->  { "asks": [ask] }
POST   /v1/asks/:id/cancel   Bearer, the asker, while open                                                ->  ask
POST   /v1/asks/:id/decline  Bearer, the payer, while open                                                ->  ask
ask       { "id": "<32 hex>", "asker", "payer", "amount", "reason", "state": "open"|"paid"|"declined"|"cancelled",
            "createdAt", "updatedAt", "paidTxHash": "<64 hex>"|null }
```

- The relay keeps only the SHA-256 of a token. A wallet has at most 10 live sessions; the 11th signs the older ones out. A session can be revoked.
- Ask creation is idempotent per asker and key. A wallet has at most 50 open asks (`429`).
- Someone who is neither side of an ask gets `404`, the same as for an ask that does not exist. Cancelling twice is `200`; closing a closed ask the other way is `409`.
- Tests: `relay/src/server/asks.http.test.ts`. Live: `npm run e2e:asks`.

## Voice notes (D-079)

A voice note is a short m4a that rides along with a hiy. The relay stores it; only the two people in the hiy can fetch it. It is **not end-to-end encrypted**: the relay can hear it (testnet only for now).

- `POST /v1/voice?to=<recipient address>`: Bearer session token, `content-type: audio/mp4`, the raw m4a as the body. Answers `{ "id": "<32 hex>", "durationMs": n, "bytes": n }`. The id is 128 random bits.
- `GET /v1/voice/:voiceId`: Bearer session token. Only the uploader and the recipient get the bytes (`audio/mp4`); anyone else gets the same 404 as for a note that does not exist.
- `POST /v1/hiys/prepare` takes an optional `voiceId`. It must exist (else 404) and must have been uploaded by the payer for this recipient (else 403). The direct-hiy list (`GET /v1/hiys`) then carries `voice: { id, durationMs }` (or `null`).
- Limits: 1 MB, 60 seconds (read from the file's own header, 500 ms of slack), 100 uploads a day per uploader. Over the size is 413 `too_large`; a file that is not an m4a, or too long, is 400 `invalid_request`; over the daily count is 429 `rate_limited`.

## Hiyves and bills (D-091, D-092)

A hiyve is a shared space of 2 to 12 Hiy accounts. Only members can see it; anyone else gets the same 404 as for a hiyve that does not exist. A bill is an amount the creator already paid, divided evenly among the hiyve's members; everyone else pays the creator back with an ordinary hiy that carries the bill id.

- `POST /v1/hiyves` (Bearer session): `{ name?, members: [1 to 11 addresses], idempotencyKey }`. The caller is added as a member, duplicates are folded, every member must be a Hiy account. Idempotent per creator and key. At most 50 hiyves per account (`429`).
- `GET /v1/hiyves`, `GET /v1/hiyves/:hiyveId`: the caller's hiyves; a member's view of one.
- `POST /v1/hiyves/:hiyveId/bills`: `{ title, total, idempotencyKey, owing?: [addresses], includeMe? }`. `total` is base units (7 decimals). It is divided evenly among the members who owe (default: all); the remainder base units go one each to the first addresses in sorted order, so the shares always add up to the total. The creator's own share is created already paid. At most 50 open bills per hiyve (`429`).
- `GET /v1/hiyves/:hiyveId/bills`: newest first, each with `shares[{ address, amount, state, paidTxHash }]` and `state: open | settled`.
- `POST /v1/hiys/prepare` takes an optional `billId`. The payer must hold an unpaid share (`404` if not a member, `409` if the share is already paid or has another hiy in flight), the recipient must be the creator (`403`), the amount must be exactly the share (`403`), and a bill cannot be combined with an ask (`400`).
- A share is marked paid only when that hiy succeeded on chain with exactly that payer, creator and amount. When the last share is paid the bill becomes `settled`; the state change and the `bill_events` row are one transaction, so settled fires exactly once.
- **Sender accounts (D-092).** An account's sequence number moves only when a transaction confirms, so one source account sends one transaction per ledger. `RELAY_SENDER_SECRETS` (comma separated, never printed; `npm run setup:senders` makes and funds five on testnet) gives each in-flight transaction its own account, so five members can pay at the same moment. Without them the relay account sends one at a time. The faucet always sends from the relay account, because it holds the USDC.
- Tests: `relay/src/server/hiyves.http.test.ts`, `chain.test.ts` (pool). Live: `npm run e2e:hiyve`.

## Profile pictures (D-120)

- `PUT /v1/avatar` (session; allowed from the web origins, D-121): the body is a JPEG (`content-type: image/jpeg`), at most 64 KB and 512 by 512 pixels. The relay reads the JPEG frame header to check the size; it never decodes the picture. `200 { updatedAt, size }` on success, `413` when too large, `400` when it is not a JPEG or too wide. At most 20 changes a day per account (`429`).
- `DELETE /v1/avatar` (session): removes the picture. `200 {}`, also when there was none.
- `GET /v1/avatar/:address` (session): the picture of that account as `image/jpeg`, with `cache-control: private, no-cache` and an `ETag` (the time it was set). Allowed for the account itself and for an account that has a hiy (pending or succeeded), an ask or a hiyve in common with it. Anyone else gets `404`, the same as when there is no picture, so the route does not say who has one.
- Stored in the `avatars` table (schema version 10). The relay can read the pictures it holds (test network only).
- Tests: `relay/src/server/avatars.http.test.ts`, `store.test.ts`.

## Health and backups (D-094)

- `GET /health` answers `200 {"status":"ok"}` with no session, no attestation and no database access. Hosts use it to know the process is up.
- Backups: with `BACKUP_EVERY_HOURS` above 0 the relay writes a consistent copy of its database into `BACKUP_DIR` at start and then every that many hours, keeping the newest `BACKUP_KEEP` (default 3). A copy is written as `.partial` and renamed, so a half-written file is never taken for a backup.
- Hosting: see `docs/ops/hosting.md`.

## Errors

Every non-2xx response has this body:

```
{ "error": { "code": "<snake_case>", "message": "<human text>", "cause"?: "<decoded diagnostic>" } }
```

`cause` is set when the failure came from the Stellar network. It is the Soroban diagnostic events decoded to text, with OpenZeppelin contract error codes named, for example `Error(Contract, #3114) [ChallengeInvalid]`. A bare `Error(Auth, InvalidAction)` headline is never the whole answer.

| HTTP | `code` | When |
|---|---|---|
| 400 | `invalid_request` | the body or path fails validation (`message` names the field) |
| 401 | `attestation_required` | attestation missing or invalid |
| 403 | `policy_denied` | a contract or function outside the allowlist, or an account the factory did not deploy |
| 413 | `too_large` | a voice note over 1 MB |
| 401 | `session_required` | an ask route without a live session token (missing, malformed, unknown, expired or signed out) |
| 404 | `not_found` | unknown `preparedId`, or an ask you are not a side of |
| 409 | `conflict` | an idempotency key reused with a different body; a transfer that was already submitted with a different signed entry; any submit for a `rejected` transfer |
| 410 | `expired` | the prepared transfer was never sent and is older than 15 minutes (`/submit` and `GET`) |
| 422 | `entry_mismatch` | the signed entry differs from the prepared one beyond signature and expiration |
| 422 | `expired_signature` | `signatureExpirationLedger` is not in the future |
| 422 | `simulation_failed` | enforcing simulation rejected the entry; `cause` says why |
| 422 | `transaction_failed` | the transaction was submitted and failed on chain |
| 429 | `rate_limited` | a per-account or per-IP limit; `Retry-After` is set |
| 502 | `network_error` | the Stellar RPC is unreachable or answered nonsense, the network is busy (`TRY_AGAIN_LATER`) or refused the transaction before including it (`cause` says why, for example `txBadSeq`) |
| 500 | `internal` | anything else; nothing internal is leaked |

## Policy (SPEC 4.4)

- **Contracts the relay will invoke:** the canonical USDC SAC and the account factory. Nothing else. Accounts the factory deployed (recorded in the relay's `accounts` table when `/deploy` succeeds) are the only addresses allowed as the `from` of a transfer; the relay never calls them directly.
- **Functions:** `transfer` on the USDC SAC; `deploy` and the read-only `predict_address` on the factory. Nothing else. The chain gateway asserts this before it builds any call, and `/prepare` asserts it again on the entry the simulation returned.
- **Rate limits:** per account and per client IP, with the limits and the window in the relay configuration. Over the limit is `429`.

## Running it

`npm run start` in `relay/` (needs `relay/.env` with `RELAY_SOURCE_SECRET`, the contracts deployed, `npm run setup:relay-account` done). Configuration comes from the environment; every variable has a default:

| Variable | Default | Meaning |
|---|---|---|
| `NODE_ENV` | `production` | `development`, `test` or `production`; production hides internals in error answers and refuses `HIY_DEV_OTP` |
| `HIY_NETWORK` | unset | `testnet` switches on testnet-only features (the faucet route); unset means none |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | listen address |
| `HIY_DB_PATH` | `data/relay.sqlite` | SQLite file (`data/` is git-ignored); `:memory:` for tests |
| `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_PER_IP`, `RATE_LIMIT_PER_ACCOUNT` | `60000`, `120`, `30` | fixed windows, in memory |
| `WEB_ORIGINS` | `https://hiy-passkey.vercel.app` | browser origins allowed by CORS (exact match; no wildcard; http only for localhost); empty means none |
| `CREDENTIAL_LOOKUP_PER_IP` | `20` | lookups of `GET /v1/accounts/by-credential/{credentialId}` per client per window |
| `PREPARED_TTL_SECONDS` | `900` | how long a prepared transfer can be submitted |
| `SUBMIT_POLL_SECONDS` | `30` | how long `/submit` waits for confirmation |
| `TRUST_PROXY` | `false` | take the client IP from `X-Forwarded-For`; only behind a proxy that sets it |
| `LOG_LEVEL` | `info` | pino level; request bodies are never logged |

Rate limits count every `/v1` request per client IP, and per account: the passkey's `credentialId` for `/predict` and `/deploy`, `from` for `/prepare`, and the transfer's `from` for `/submit` and `GET`. They are per process and reset on restart.

## Verified on testnet

`npm run test:integration` (`relay/integration/http-e2e.test.ts`) runs the whole flow through this API over a real socket with a software passkey, then the negative cases below through `/submit`. The last run's public output is `docs/relay-v1-testnet-run.json` (transaction hashes, status codes, `cause` text).

| Case | What is sent | Result |
|---|---|---|
| main | valid signature | `200 success` |
| a | the signed entry of an earlier transfer, for a new identical transfer | `422 entry_mismatch` (nonce), stopped by the relay |
| a2 | that earlier signature moved into the new transfer's own entry | `422 simulation_failed`, `Error(Contract, #3114) [ChallengeInvalid]` |
| b | the same signature in its high-S form | `422 simulation_failed`, `not normalized to low form` |
| c | the invocation changed to a larger amount after signing | `422 entry_mismatch` (rootInvocation), stopped by the relay |
| c2 | a signature for one amount in the entry for another | `422 simulation_failed`, `#3114 [ChallengeInvalid]` |
| d | signature from a different P-256 key | `422 simulation_failed`, `failed secp256r1 verification` |
| d2 | the other key presented as the signer | `422 simulation_failed`, `#3002 [UnvalidatedContext]` |
| e | an expiration already in the past | `422 expired_signature`, stopped by the relay |
| f | user-verification bit clear | `422 simulation_failed`, `#3117 [VerifiedBitNotSet]` |

After every rejected case no balance moved. The transfer is still `prepared` until the third rejected submit, when it becomes `rejected`.

## Samples

`docs/vectors/relay-v1/` holds one `{ "request", "response" }` file per endpoint, built from the golden vector (`docs/vectors/auth-digest.json`): `predict`, `deploy`, `prepare`, `submit`, `status-success`, `status-failed`, `status-rejected`, `error`. The Swift tests assert the client sends exactly each `request` and decodes each `response`. The relay's tests validate the same files against its request and response schemas.

## Web access (D-114)

- **CORS.** Answers to an origin in `WEB_ORIGINS` carry `Access-Control-Allow-Origin` (that origin, never `*`), `Vary: Origin` and `Access-Control-Expose-Headers: Retry-After`, including errors and 429s. Preflights (`OPTIONS`) from a listed origin get 204 with methods `GET, POST, PUT, DELETE, OPTIONS`, headers `Content-Type, Authorization`, max age 600; from any other origin 403. Credentials are never allowed.
- **`GET /v1/accounts/by-credential/{credentialId}`.** Recovery on a new browser: finds the wallet whose passkey has this id. Returns only `{address, credentialId, publicKey}`; unknown id is 404 `not_found`; a malformed id is 400. Rate limited per client by `CREDENTIAL_LOOKUP_PER_IP`. The public key and address are already public on the network; the lookup adds nothing that is secret.
