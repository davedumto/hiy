# Hiy: Decisions log

`Hiy_Product_Vision.md` and `Hiy_Technical_Specification.md` are frozen. Changes to them are recorded here, not made in them. Where this log and the SPEC disagree, this log wins.

- IDs here (`D-001`…) are separate from the SPEC's own §11 IDs (`D1`…`D7`, `P1`…`P3`). Cross-references name the SPEC ID explicitly.
- Status values: **Accepted** (in force), **Accepted, not built** (decided, deliberately not implemented yet), **Pending input** (blocked on a value we do not have), **Correction** (the SPEC is wrong; source-verified).
- Sources: "CTO" means a decision given in the session prompts. "Spike A/B/C" means `docs/spikes/`.

| ID | Decision | Status | SPEC sections affected |
|---|---|---|---|
| D-001 | Own small Swift signer; no SwiftPasskeyKit | Accepted | §2.2, §3.2, §11 D7 |
| D-002 | No fee-bump; the relay is tx source and fee payer | Accepted | §1 diagram, §4.1, §4.4 |
| D-003 | No inbox `G…` key | Accepted | §3.3, §11 D4 |
| D-004 | Escrow claim uses a claim public key | Accepted, not built | §4.3, §4.5 |
| D-005 | No CloudKit for the hackathon; the relay carries notifications | Accepted | §1, §3.1, §4.1, §6 |
| D-006 | Security invariants stand | Accepted | §7, §8, §4.1 |
| D-007 | `RP_ID` and `TEAM_ID` not yet supplied; the iPad is the test device | Pending input | §3.2 |
| D-008 | `soroban-sdk` 28.0.0 and `stellar-accounts` 0.8.0 | Accepted | §3.2 |
| D-009 | OpenZeppelin `stellar-contracts` tag v0.8.0; no release candidates | Accepted | §3.2 |
| D-010 | Client builds the auth digest and challenge; relay only simulates | Accepted | §3.2, §4.1, §4.4 |
| D-011 | Keep the hand-written CBOR decoder | Accepted | §2.2 |
| D-012 | VISION and SPEC frozen; §3.1 edit reverted | Accepted | §3.1 |
| D-013 | Git repository; `/docs` is the source of truth; no remote yet | Accepted | none |
| D-014 | Address recovery design recorded | Accepted, not built | §3.4 |
| D-015 | Smart account address derives from the full signer set | Correction | §3.2 step 5, §11 P3 |
| D-016 | The passkey signs the auth digest, not the host payload hash | Correction | §3.2, §4.1 |

---

## D-001: Own small Swift signer; no SwiftPasskeyKit

- **Date:** 2026-12-19
- **Decision:** The Swift client contains its own passkey signing code. `SwiftPasskeyKit` is not used.
- **Reason:** SPEC §2.2 describes it as experimental and unofficial. The surface we need is small and pure logic: CBOR, COSE key to 65-byte uncompressed P-256, authenticator data, DER to raw 64-byte `r||s` with low-S. Spike B implements and host-tests that surface (73 tests), so owning it is cheap and keeps it auditable.
- **SPEC affected:** §2.2 and §3.2 say "or uses SwiftPasskeyKit after evaluation". §11 D7 is closed in favour of "own signer".

## D-002: No fee-bump; the relay is the transaction source and fee payer

- **Date:** 2026-12-19
- **Decision:** The relay's funded account is the source account and fee payer of every transaction. The relay signs the transaction envelope. The passkey signs only the Soroban authorization entry. Nothing else signs envelopes.
- **Reason:** Smart-account authorization lives in the auth entry, separate from the envelope. With the relay as source there is nothing to wrap, so a fee-bump layer adds a second signature path for no benefit.
- **SPEC affected:** §1 diagram edge "fee-bump submission"; §4.1 and §4.4 ("sponsored transaction"). Read these as "relay-sourced transaction".

## D-003: No inbox `G…` key

- **Date:** 2026-12-19
- **Decision:** The app does not create or sync an Ed25519 inbox key.
- **Reason:** CTO override. It removes a second key type and the synced-key storage problem that §3.3 already has to work around.
- **SPEC affected:** §3.3 (the "inbox key" design and "Outbound to `G…`" flow are not built). §11 D4 ("Inbox key sync") becomes moot. Outbound payments to a classic `G…` address are a direct SAC `transfer` from the smart account, which Part B demonstrates.

## D-004: Escrow claim uses a claim public key

- **Date:** 2026-12-19
- **Decision:** The escrow contract (later phase) verifies a claim against a claim **public key**. It does not use the hash-of-secret scheme in §4.3.
- **Reason:** CTO override. The detail was not specified; the interface is settled when the escrow is built.
- **SPEC affected:** §4.3 (`create_drop(claim_key_hash, …)` and `claim(claim_secret, …)`), §4.5. How this interacts with the SPEC §11 D2 relay-held claim record is to be settled at that point. Not built now.

## D-005: No CloudKit for the hackathon

- **Date:** 2026-12-19
- **Decision:** No CloudKit in the hackathon build. The relay carries notifications between clients.
- **Reason:** CTO override, for scope.
- **SPEC affected:** §1, §3.1 (identity via `fetchUserRecordID`), §4.1 (`ChannelEvent` written to CloudKit, silent push), §6. Where those sections say CloudKit, read "relay". Sourcing the user's Apple ID name and photo is not pursued; how it would be done is **UNVERIFIED** and was not researched.

## D-006: Security invariants stand

- **Date:** 2026-12-19
- **Decision:** These hold throughout:
  - **No blind signing:** the user sees destination, amount, token and local-currency equivalent before Face ID (§8).
  - **The AI never signs** (§7).
  - **Canonical USDC only:** one constant per network (§8).
  - **Idempotency keys** on every sponsor and partner request (§8).
  - **Money is Int64 base units with 7 decimals.** Never `Double` or `Float`. (§4.1 gives the 7 decimals; the Int64 rule is the CTO's.)
- **Reason:** CTO. Restated so they are not lost when the SPEC is frozen.
- **SPEC affected:** none. Testnet note: the mainnet USDC issuer in §4.1 must not be used on testnet. Spike A uses Circle's testnet issuer.

## D-007: `RP_ID` and `TEAM_ID` not yet supplied; the iPad is the test device

- **Date:** 2026-12-19
- **Decision:** `RP_ID` and `TEAM_ID` are blank for now. The attached iPad is an acceptable device for the passkey run. Until they are supplied, the on-device passkey work (Register and Sign on the iPad, hosting the AASA file, saving fixtures) is not done.
- **Reason:** A passkey needs a relying party domain that serves `/.well-known/apple-app-site-association` listing the app, and a signed build for the device. Neither exists yet. Observed on 2026-12-19 and not conclusive about ownership: `hiy.app` resolves, and its AASA path returns HTTP 404. This Mac has 0 code-signing identities.
- **SPEC affected:** §3.2 step 1 ("relying party `hiy.app`") is unconfirmed. Spike B code ships with `PasskeyConfig.rpID = nil`, so the UI cannot run against an unowned domain by accident.

## D-008: `soroban-sdk` 28.0.0 and `stellar-accounts` 0.8.0

- **Date:** 2026-12-19
- **Decision:** `/contracts` pins `soroban-sdk = "28.0.0"` and depends on `stellar-accounts = "0.8.0"`.
- **Reason:** OpenZeppelin v0.8.0 targets SDK 28. The scaffold started on 30.1.0, the newest on crates.io, which would not be compatible with the OZ crates.
- **SPEC affected:** none (the SPEC does not name versions).

## D-009: OpenZeppelin tag v0.8.0; no release candidates

- **Date:** 2026-12-19
- **Decision:** Track OpenZeppelin `stellar-contracts` at tag `v0.8.0` (commit `ddc327eb92d63709436da3a8455f641c2d5476c5`). Do not adopt `v0.9.0-rc.1`.
- **Reason:** CTO: no release candidates. Spike C also found the verifier and storage files identical in `v0.9.0-rc.1`, so nothing is missed.
- **SPEC affected:** §3.2 "Smart account [PARTIAL]": the framework is now pinned.

## D-010: The client builds the auth digest and challenge; the relay only simulates

- **Date:** 2026-12-19
- **Decision:** The Swift client builds `AuthDigestPreimage` and the WebAuthn challenge using the Soneso SDK's XDR types. The relay only simulates and submits. Before signing, the client re-checks the invocation it is about to authorise: contract is the canonical USDC SAC, function is `transfer`, and `from`, `to` and `amount` equal what the user confirmed.
- **Reason:** The signature is the user's consent. The party that asks for consent must construct what is signed and must not trust a relay-supplied digest (consistent with "no blind signing", D-006).
- **SPEC affected:** §3.2, §4.1 (the "Auth entries and footprint" step), §4.4. The relay's own checks in §4.1 ("Validate contract, function, limits, quota") remain in addition.

## D-011: Keep the hand-written CBOR decoder

- **Date:** 2026-12-19
- **Decision:** Keep the hand-written decoder in `ios/HiyApp/Passkey/CBOR.swift`. Do not add `valpackett/SwiftCBOR`.
- **Reason:** CTO decision; no reason was given. For the record, from the code: the decoder handles only what a WebAuthn attestation contains, has a depth limit and strict handling, and is host-tested. The alternative package is maintained (checked 2026-12-19) but we have not audited it.
- **SPEC affected:** none.

## D-012: VISION and SPEC are frozen; the §3.1 edit is reverted

- **Date:** 2026-12-19
- **Decision:** `Hiy_Product_Vision.md` and `Hiy_Technical_Specification.md` are not edited again. The one exception is a single "Superseded where noted" line at the top of the SPEC. SPEC §3.1 had been edited earlier in the session to add a name-and-photo bullet; that edit is reverted in both copies (commit "docs: revert SPEC 3.1 identity edit").
- **Reason:** CTO. The §3.1 claim was not verified, so it should not sit in the reference document.
- **SPEC affected:** §3.1 is back to its original text.

## D-013: Git repository; `/docs` is the source of truth; no remote yet

- **Date:** 2026-12-19
- **Decision:** The directory is a git repository (default branch `main`). `/docs` holds the only copy of VISION and SPEC; the root copies are deleted. No remote is configured and nothing is pushed.
- **Reason:** CTO will create the remote.
- **SPEC affected:** none.

## D-014: Address recovery design (recorded, not built)

- **Date:** 2026-12-19
- **Decision:** A new device finds the user's smart account in one of two ways:
  1. A synced Keychain item holding the **public** wallet descriptor `{credentialId, publicKey, cAddress}`.
  2. A relay index keyed by `credentialId`.
  Neither is built now.
- **Reason:** Per D-015 the `C…` address cannot be recomputed from a credential ID alone; it needs the full signer set. The passkey itself syncs, but the address does not, so something has to carry the descriptor. It holds only public data.
- **SPEC affected:** §3.4 Recovery says "the synced passkey" is the primary path. That works only together with this descriptor.

## D-015: The smart account address derives from the full signer set

- **Date:** 2026-12-19
- **Decision (correction):** SPEC §3.2 step 5 and the diagram line "Derive C… address from credential ID and salt" are wrong. In OpenZeppelin v0.8.0 the factory derives the address from the full signer list, the policies and a `u32` salt:
  - `chain_salt = sha256(XDR((canonical_signers, policies, salt)))`
  - address = `sha256(XDR(HashIdPreimage::ContractId{network_id, ContractIdPreimage::Address{deployer = factory, salt = chain_salt}}))`
  - For a WebAuthn signer, `key_data = 65-byte uncompressed P-256 key || credentialId`, so the public key is an input as well as the credential ID.
  - The account wasm hash is not an input.
  - `canonical_signers` calls the verifier's `batch_canonicalize_key` across contracts, so the verifier contract must exist before the address can be predicted.
- **Status:** read from source in Spike C (`factory/src/contract.rs`). Confirmed on testnet in Part B (see `docs/e2e-smart-account.md` and `docs/vectors/auth-digest.json`).
- **SPEC affected:** §3.2 step 5 and its diagram line. Closes §11 **P3** ("Smart account derivation helper").

## D-016: The passkey signs the auth digest, not the host payload hash

- **Date:** 2026-12-19
- **Decision (correction):** SPEC §4.1 ("Sign authorization payload hash") and §3.2 are incomplete. The WebAuthn challenge is not the Soroban host's authorization payload hash. It is:
  - `digest = sha256(XDR(AuthDigestPreimage{ account, signature_payload, context_rule_ids }))`
  - `challenge = base64url_nopad(digest)`, 43 characters
  - `signature_payload` is the host's hash of the `SorobanAuthorization` preimage (network id, nonce, signature expiration ledger, invocation).
  - The verifier recomputes the challenge from that digest, so a signature over the bare host payload hash fails.
  - The WebAuthn signature covers `sha256(authenticatorData || sha256(clientDataJSON))`. The signature must be low-S; the Soroban host rejects high-S.
- **Status:** read from source in Spike C (`verifiers/webauthn.rs`, `smart_account/storage.rs`, and `soroban-env-host` 30.0.1). Whether the 28.x host used with v0.8.0 behaves the same on low-S is **UNVERIFIED**. Part B tests high-S on testnet. Golden vectors are in `docs/vectors/auth-digest.json`.
- **SPEC affected:** §3.2 and the §4.1 diagram step "Sign authorization payload hash".
