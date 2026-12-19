# Relay v1 API

The HTTP contract between the iOS app (`HiyStellar/RelayClient.swift`) and the relay (`relay/src/server`). Both sides test against the same sample bodies in `docs/vectors/relay-v1/*.json`. Testnet only.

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

Every `/v1` request is gated by App Attest. In this build the check is a stub: with `HIY_DEV_SKIP_ATTEST=true` the relay accepts requests without attestation and logs a warning for each one. The relay refuses to start with that flag when `NODE_ENV=production`, and the middleware rejects every request in production because attestation is not implemented yet. The real header is not defined here.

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
response  { "address": "C...", "txHash": "<64 hex>" }
```

Replaying the same key with the same body returns the same answer without a second transaction. The same key with a different body is `409 conflict`. If the address already exists on chain (deployed under another key), the endpoint answers with that address and the original deploy hash if known, and does not send a transaction.

### `POST /v1/transfers/prepare`

Build a SAC `transfer(from, to, amount)` with the relay as source, simulate it in recording mode, and return the one authorization entry the account has to sign.

```
request   { "from": "C...", "to": "G... or C...", "amount": "<base units>", "idempotencyKey" }
response  { "preparedId", "authEntryXdr", "latestLedger": <u32>, "networkPassphrase" }
```

- `from` must be a smart account the factory deployed (policy below). `to` must not be the relay's own account.
- The entry is v2 address credentials (D-018). It has no signature and carries the nonce that recording chose.
- `latestLedger` is the ledger of the simulation. The client picks `signatureExpirationLedger` from it (the app uses `latestLedger + 100`).
- Idempotent: the same key with the same body returns the same `preparedId` and entry, with the same nonce. A different body is `409 conflict`. A prepared transfer is kept for 15 minutes.

### `POST /v1/transfers/submit`

```
request   { "preparedId", "signedAuthEntryXdr", "signatureExpirationLedger": <u32> }
response  { "txHash": "<64 hex>", "status": "success" | "pending" }
```

In order, the relay:

1. loads the prepared transfer (`404 not_found`; `410 expired` after the 15 minutes);
2. checks the signed entry equals the stored entry in everything except the credentials `signature` and `signatureExpirationLedger` (`422 entry_mismatch`), and that the expiration is still in the future (`422 expired_signature`);
3. rebuilds the transaction with the signed entry and re-simulates it in **enforcing** mode, which runs the account's `__check_auth` (`422 simulation_failed`, with `cause`);
4. signs as the source account, submits, and polls `getTransaction` for up to 30 seconds;
5. stores the result.

`status` is `success` when the transaction was confirmed within the poll window and `pending` when it was submitted but not yet confirmed (poll `GET /v1/transfers/:preparedId`). A transaction that fails on chain answers `422 transaction_failed` and the stored status is `failed`.

Idempotent: submitting the same `preparedId` again with the same signed entry returns the stored result and never sends a second transaction. A different signed entry for a prepared transfer that was already submitted is `409 conflict`.

### `GET /v1/transfers/:preparedId`

```
response  { "preparedId", "status": "prepared" | "pending" | "success" | "failed",
            "txHash": "<64 hex>" | null,
            "error"?: { "code", "message", "cause"? } }     // present when status is failed
```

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
| 404 | `not_found` | unknown `preparedId` |
| 409 | `conflict` | an idempotency key reused with a different body |
| 410 | `expired` | the prepared transfer is older than 15 minutes |
| 422 | `entry_mismatch` | the signed entry differs from the prepared one beyond signature and expiration |
| 422 | `expired_signature` | `signatureExpirationLedger` is not in the future |
| 422 | `simulation_failed` | enforcing simulation rejected the entry; `cause` says why |
| 422 | `transaction_failed` | the transaction was submitted and failed on chain |
| 429 | `rate_limited` | a per-account or per-IP limit; `Retry-After` is set |
| 502 | `network_error` | the Stellar RPC is unreachable or answered nonsense |
| 500 | `internal` | anything else; nothing internal is leaked |

## Policy (SPEC 4.4)

- **Contracts the relay will invoke:** the canonical USDC SAC, the account factory, and accounts the factory deployed (recorded in the relay's `accounts` table when `/deploy` succeeds). Nothing else.
- **Functions:** `transfer` on the USDC SAC, `deploy` on the factory. Nothing else.
- **Rate limits:** per account and per client IP, with the limits and the window in the relay configuration. Over the limit is `429`.

## Samples

`docs/vectors/relay-v1/` holds one `{ "request", "response" }` file per endpoint, built from the golden vector (`docs/vectors/auth-digest.json`): `predict`, `deploy`, `prepare`, `submit`, `status-success`, `status-failed`, `error`. The Swift tests assert the client sends exactly each `request` and decodes each `response`. The relay's tests validate the same files against its request and response schemas.
