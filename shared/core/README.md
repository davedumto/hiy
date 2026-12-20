# @hiy/core

The Hiy wallet encoding that runs in a browser. It is a port of `relay/src/smartAccount.ts`,
`accountAddress.ts`, `usdc.ts` and the signed-request text, plus the no-blind-signing guard from the Mac app
(`InvocationGuard.swift`, `EscrowInvocationGuard.swift`). The relay keeps its own copy because Railway stages only
`relay/`; tests here compare the two on generated inputs and on every file in `docs/vectors`, so they cannot drift.

No `node:` imports, no `Buffer`, no `process`. Bytes are `Uint8Array`. XDR comes from
`@stellar/stellar-sdk/base` (no network client); hashing is `@noble/hashes`.

| Module | What it does |
|--------|--------------|
| `bytes` | hex, base64, base64url, sha256, concat |
| `usdc` | base units as `bigint`, 7 decimals; `formatDollars` for screens |
| `address` | the account address from a passkey, offline |
| `digest` | host payload, auth digest, WebAuthn challenge, one context rule id per context |
| `signature` | DER to 64-byte low-S, `WebAuthnSigData`, `AuthPayload` |
| `entry` | read an auth entry, complete it from a browser assertion |
| `guard` | refuse any entry that is not exactly the hiy or hiyve step the person approved; `GuardRejection` names the field |
| `signedRequest` | the text a wallet signs for tag and session requests |
| `copy` | `makeCopy(shared/copy/en.json)`; unknown keys and unfilled placeholders throw |
| `tokens` | `colors.json` as CSS custom properties |

    npm test          # node --import tsx --test, no browser
    npm run typecheck
