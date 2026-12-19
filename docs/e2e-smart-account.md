# End-to-end smart account transfer (testnet)

Proves SPEC 4.1 on Stellar testnet with a **software P-256 key standing in for the passkey**. It is not a passkey test: no Secure Enclave, no AuthenticationServices, and the relying party is the placeholder `rp.hiy.invalid` (D-007). What it does prove is the chain side: OZ smart account, WebAuthn verifier, factory, the signature construction in D-016 and D-017, and the golden vectors a Swift client must reproduce.

Last run: 2026-12-19, testnet protocol 30. Every case below met its expectation.

## Run it

```bash
cd contracts && ./scripts/test.sh        # build wasm with `stellar contract build`, run the OZ tests (18 pass)
cd ../relay
npm run setup:relay-account              # once: creates relay/.env with RELAY_SOURCE_SECRET, friendbot, Circle USDC via the DEX
npm run deploy:contracts                 # once: uploads wasm, deploys verifier + factory, writes contracts/deployments/testnet.json
npm run e2e                              # the full scenario; exit 0 only if every case meets its expectation
npm test                                 # 69 offline tests, including docs/vectors/auth-digest.json recomputed from its inputs
```

`deploy:contracts` is a no-op when the recorded deployment is intact. `-- --force` redeploys. `e2e` creates a new smart account, passkey and recipient each run and rewrites `docs/vectors/auth-digest.json`, so commit the vectors together with a green `npm test`.

## Deployed on testnet (`contracts/deployments/testnet.json`)

| Contract | Id | Wasm hash |
|---|---|---|
| WebAuthn verifier | `CB5JK6RG2GZQLTWKYYAUY2CKRYII6Z2RQHKTXHKHZQH5AX4AXKB5H3Y7` | `2346d486a8ac4620fbf679af354fd0a5aade37050872caf7c59be4dbca1c5c64` |
| Account factory | `CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY` | `6d62cd518c4c7a91add36581ad9103704dc131644a9b7f50674ea129021f57a0` |
| Smart account (wasm only) | deployed per user by the factory | `4eb1b3afb428ee981157b421867907536fec126e0ba1ea1beadfa74e83a7a88e` |

The factory pins the smart-account wasm hash in its constructor. The relay account `GAS3MOAZZTXRZXDBVLS5GH2FTTUNRPLGOM43IXN6CES7773D2NIUBV6F` uploaded and deployed everything and is the source and fee payer of every transaction (D-002). Wasm hashes depend on the toolchain that built them, so another machine will produce different hashes; redeploy with `--force` there.

## Scenario

1. Software P-256 key and a random 16-byte credential id. `key_data` is the 65-byte public key followed by the credential id.
2. `factory.predict_address(signers, policies = {}, salt)` by simulation.
3. Send 10 USDC (Circle testnet USDC, 7 decimals) to that address **before it exists**. The balance reads 100000000.
4. `factory.deploy(...)`. It returns the predicted address; the balance is unchanged; context rule 0 holds one signer.
5. Fresh `G…` recipient with a USDC trustline (the recipient signs its own trustline; test scaffolding only).
6. Record a SAC `transfer` of 25000000 from the account to the recipient, take the auth entry, and sign it: host payload (D-017), `AuthDigestPreimage` digest and challenge (D-016), assertion, `WebAuthnSigData`, `AuthPayload`.
7. Enforcing simulation, submit, poll.

Result of the last run: recipient 25000000, account 75000000.

| | |
|---|---|
| Transfer tx | `6ad672f273f3abc5507337d1c0ff54e4470d9a1a446ef90dd2b196f418024559` |
| Fund-before-deploy tx | `b36ce38b717b4b6c7498c5e1b1d33b7b176d19bbe85f7fe021a6e485eb794ebd` |
| Deploy tx | `614be63d899741cf8726d022b54018b04c11e0ed90d3c4e87de9130d5211e3dc` |
| Account | `CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR` |

## Negative cases

Run in enforcing simulation against the testnet RPC unless stated. A failing simulation means the host rejected the authorization; nothing was submitted, except where marked.

| Id | Case | Result | Error |
|---|---|---|---|
| a | Same signed entry on a second identical transfer (nonce replay) | fails in simulation | `Error(Auth, ExistingValue)`: "nonce already exists for address" |
| a-chain | Same replay forced on chain with the first transfer's footprint | **fails on chain** | tx `FAILED`, `invoke_host_function: trapped` |
| b | Valid signature in its high-S form | fails | host function `verify_sig_ecdsa_secp256r1`: "ECDSA signature 's' part is not normalized to low form" |
| c | Signed for 2.5 USDC, amount changed to 2.6 USDC in the operation and the entry | fails | `Error(Contract, #3114)` `ChallengeInvalid` |
| c2 | Only the operation's amount changed; entry still says 2.5 | fails | `Error(system, 6)`: "Unauthorized function call for address" |
| d | Signature from a different P-256 key, presented as the registered signer | fails | host function `verify_sig_ecdsa_secp256r1`: "failed secp256r1 verification" |
| d2 | The other key presented as the signer (not registered) | fails | `Error(Contract, #3002)` `UnvalidatedContext` |
| p-spec-bare-payload | SPEC 4.1 as written: sign the bare host payload hash | fails | `Error(Contract, #3114)` `ChallengeInvalid` |

For d2 the account rejects with `UnvalidatedContext` (#3002), not `UnauthorizedSigner` (#3016): with no policies every signer of the rule must be present, and that check runs first.

## What the verifier actually checks

Measured with one probe per row (enforcing simulation), and consistent with the source in `packages/accounts/src/verifiers/webauthn.rs`. The one row marked *source only* was not probed.

| Property | Checked? | Measured |
|---|---|---|
| `type` is `"webauthn.get"` | yes | `webauthn.create` fails with #3113 `TypeFieldInvalid` |
| `challenge` equals `base64url_nopad(digest)` | yes | #3114 `ChallengeInvalid` |
| UP flag (0x01) | yes | missing fails with #3116 `PresentBitNotSet` |
| UV flag (0x04) | yes | missing fails with #3117 `VerifiedBitNotSet` |
| BE and BS consistency | yes | BS set without BE fails with #3118 |
| BE and BS both set (flags 0x1d, what a synced Apple passkey reports) | accepted | passes |
| `rpIdHash` in authenticatorData | **no** | a hash of another RP id passes |
| `origin` in clientDataJSON | **no** | a different origin passes |
| signature counter | **no** | a non-zero counter passes |
| signature, low-S | yes (the host) | high-S fails as in case b |
| `clientDataJSON` extra fields (`crossOrigin`, ...) | ignored (*source only*) | the parsed struct has only `type` and `challenge`; not probed on chain. `origin` is an extra field too, and that probe passed |

Consequence: on chain, nothing ties an assertion to a relying party. The binding to the RP is the authenticator's job (a platform passkey only signs for the RP it was created for). The contract trusts any signature by the registered key.

## Also observed

- **Legacy v1 credentials still work.** Asking the RPC for the legacy format (`useUpgradedAuth = false`) returns v1 entries, and a v1 entry signed with the v1 host payload passed enforcing simulation. See D-017.
- **Diagnostics.** The RPC's `error` string is only the headline (`Error(Auth, InvalidAction)`). The cause is in the simulation's diagnostic events; the script decodes them.
- **Contract TTL.** The deployed contracts and wasm are not TTL-extended. If testnet archives them, `deploy:contracts -- --force` restores service.

## Files

| Path | Role |
|---|---|
| `contracts/smart-account`, `webauthn-verifier`, `account-factory` | OZ v0.8.0 examples, logic unmodified (`contracts/THIRD_PARTY.md`) |
| `contracts/deployments/testnet.json` | ids, wasm hashes, deploy and upload tx hashes |
| `relay/src/smartAccount.ts` | all encoding: signer, host payload, digest, challenge, assertion, `AuthPayload`, low-S |
| `relay/src/stellar.ts` | network helpers |
| `relay/scripts/e2e-smart-account.ts` | this scenario |
| `docs/vectors/auth-digest.json` | golden vectors for the Swift client |
