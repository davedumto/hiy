# Relay v2: claims (escrow), phone attestation, refunds

Updated 19 Dec 2026: clients are Hiy for Mac and Hiy web, and there is no App Attest (D-065, PLATFORMS.md). Extends `docs/relay-v1.md`. Same conventions (JSON, lowercase hex, base64 XDR, base-unit amount strings, `identifier` format, error body, App Attest stub, rate limits). Decisions: D-038 .. D-042. Testnet only.

The escrow contract is `contracts/escrow` (`README.md` there has the ABI, error numbers and the attestation message). A *claim* is one payment held by the contract: created by the sender, then claimed, declined, or refunded after 24 hours.

## Trust model

- The contract enforces who can be paid, when, and the 24 hour expiry. The relay and the app can only submit calls; a wrong call fails on chain.
- The relay is the transaction source and fee payer for every call below (D-042), exactly as in v1. It never holds a user key. It **does** hold the attester key (D-039): that key can authorize payout of an open claim that has no recipient.
- The client runs `EscrowInvocationGuard` on every authorization entry the relay returns, before the passkey signs (D-022).

## Claim ids

`claimId` is 32 random bytes chosen by the **sender's app**, lowercase hex (64 chars). The app stores it with the payment, so a retry of the same payment reuses it. The contract rejects a reused id, so a repeat of `create` cannot lock funds twice.

## Calls that need the user's passkey: prepare / submit

### `POST /v1/claims/prepare`

```
request   { "kind": "create" | "accept" | "decline",
            "account": "C...",            // the signer: the sender for create, the recipient for claim and decline
            "claimId": "<hex 32 bytes>",
            "idempotencyKey",
            // create only:
            "amount": "<base units>",
            "recipient": "C..." | "G...",  // omit for someone not yet on Hiy
            "phone": "+2348012345678",     // required exactly when recipient is omitted (E.164)
            "reason": "<1..140 chars>",    // required for create
            // claim and decline only: the claim's recipient is `account`
          }
response  { "preparedId", "authEntryXdr", "latestLedger", "networkPassphrase" }       // same as /v1/hiys/prepare
```

- `account` must be a smart account the factory deployed (policy as v1).
- `create`: the entry the account signs is root `escrow.create_claim(account, claimId, recipient|none, amount)` with exactly one sub-invocation: `USDC.transfer(account, escrow, amount)`.
- `accept` / `decline` (known recipient): root `escrow.claim(claimId, account, none, 0)` / `escrow.decline(claimId, account, none, 0)`, no sub-invocations. The relay checks first that the claim exists, is open and has `recipient == account`.
- Idempotent on `idempotencyKey` and request hash, and three-strike rules as v1 (D-028).
- The relay stores `reason` and, for a phone claim, the phone number (E.164), so it can verify the claimant. The phone is never returned by any endpoint.

### `POST /v1/claims/submit`
### `GET /v1/claims/prepared/:preparedId`

Same bodies and answers as `/v1/hiys/submit` and `GET /v1/hiys/:preparedId`. On success the relay records the claim (create) or its new state (claim, decline) and logs the transaction as sponsored.

## Calls that need no user signature

### `POST /v1/claims/accept`  (attested claim, or decline)

```
request   { "claimId", "recipient": "C...", "op": "accept" | "decline",
            "attestation": "<hex 64 bytes>", "validUntil": <u64 unix seconds>, "idempotencyKey" }
response  { "txHash", "status": "success" | "pending" }
```

The relay submits `escrow.claim` or `escrow.decline` with `attestation` and `validUntil` exactly as given. It does not check the signature itself beyond the format: the contract does (an invalid one fails on chain, `422 simulation_failed`). The funds go to `recipient`, which may be an account that is not deployed yet (a `C...` can receive USDC before deployment, spike A).

### `POST /v1/claims/refund`

```
request   { "claimId", "idempotencyKey" }
response  { "txHash", "status": "success" | "pending" }
```

Anyone may call it. The relay refuses (`409 conflict`, `not_expired` / `not_open`) when the contract's own state says it would fail, and otherwise submits `escrow.refund(claimId)`. The contract pays only the stored sender. The refund job (below) uses the same code path.

## Phone verification (D-039)

### `POST /v1/phone/start`

```
request   { "claimId", "phone": "+2348012345678" }
response  { "status": "sent" }          // always 200 for a well-formed request, so the answer does not reveal whether the phone matched
```

A code is sent only when `phone` equals the phone the sender gave for this open phone claim. A six digit code, valid 10 minutes, at most 5 wrong attempts, at most 3 codes per claim per hour. The code is stored hashed. In this build the "SMS" is a **mock**: with `HIY_DEV_OTP=true` the code is written to the relay's dev log file; the relay refuses to start with that flag in production, and there is no real SMS provider yet.

### `POST /v1/phone/verify`

```
request   { "claimId", "phone", "code": "123456", "recipient": "C...", "op": "accept" | "decline" }
response  { "attestation": "<hex 64>", "validUntil": <u64 unix seconds>, "op": "accept" | "decline" }
```

On a correct code for an open, unexpired phone claim the relay signs the attestation message (`contracts/escrow/README.md`) for exactly this `recipient` and `op`, valid for 10 minutes and never past the claim's expiry. The code is used up. Errors: `403 policy_denied` (wrong code or phone, with a generic message), `410 expired` (claim expired), `409 conflict` (claim not open), `429 rate_limited`.

## Reading claims

### `GET /v1/claims?account=C...`

```
response  { "claims": [ { "claimId", "sender": "C...", "recipient": "C..." | "G..." | null,
                         "recipientIsPhone": bool, "amount": "<base units>", "reason": "...",
                         "createdAt": <unix s>, "expiresAt": <unix s>,
                         "state": "open" | "accepted" | "declined" | "refunded",
                         "createTxHash": "<hex>" | null, "settleTxHash": "<hex>" | null } ] }
```

Claims where `account` is the sender or the recipient, newest first, at most 100. Open claims past their expiry are re-read from the contract (the contract's state wins over the relay's record) before answering. Public data only (testnet): amounts and reasons are readable by anyone who knows an account address. `GET /v1/claims/:claimId` returns one claim.

## Refund job

Every `REFUND_JOB_INTERVAL_SECONDS` (default 60) the relay looks at the claims it holds as open whose `expiresAt` has passed, reads each from the contract, and submits `refund` for those the contract still has Open and expired. Per claim it runs under a lock and records the refund hash before moving on. A claim the contract already settled is only marked. Running the job twice, or twice at once, sends one refund per claim. A relayer or network failure leaves the claim open to be picked up on the next run.

## Sponsored transactions

Each transaction the relay pays for is logged (`sponsored`: kind `create|claim|decline|refund|hiy|deploy`, account, claim id, hash; never keys or codes) and kept in the `sponsored_txs` table.

## Errors added

| HTTP | `code` | When |
|---|---|---|
| 403 | `policy_denied` | a contract or function outside the allowlist (now also the escrow: `create_claim`, `accept`, `decline`, `refund`), a wrong phone code |
| 409 | `conflict` | claim not open, not expired yet, already exists, reused key with a different body |
| 410 | `expired` | the claim expired (claim, decline, verify) |

## Signing note (D-043)

The signature payload carries one context rule id per authorization context. A `create` entry has two contexts (the escrow call and the USDC sub-transfer), so the client signs with `[0, 0]`; claim and decline have one. A client that signs a create with `[0]` is rejected on chain (error 3014) even though the relay accepts the entry.

## Direct hiys (D-063)

`GET /v1/hiys?account=<C address>` returns `{ "hiys": [ { preparedId, idempotencyKey, from, to, amount, reason, state, txHash, createdAt } ] }`: the plain hiys (no escrow) the account sent or received, newest first, at most 200. `state` is `pending` or `success`. `POST /v1/hiys/prepare` accepts an optional `reason` (1 to 280 characters, no control characters).
