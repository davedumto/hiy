# Hiy: Decisions log

`Hiy_Product_Vision.md` and `Hiy_Technical_Specification.md` are frozen. Changes to them are recorded here, not made in them. Where this log and the SPEC disagree, this log wins.

- IDs here (`D-001`…) are separate from the SPEC's own §11 IDs (`D1`…`D7`, `P1`…`P3`). Cross-references name the SPEC ID explicitly.
- Status values: **Accepted** (in force), **Accepted, not built** (decided, deliberately not implemented yet), **Pending input** (blocked on a value we do not have), **Correction** (the SPEC is wrong; source-verified).
- **Superseded by D-xxx** (or **superseded in part by D-xxx**): the entry is kept for history, but the named decision is now the one in force for what it covers. Superseded entries are never deleted.
- Sources: "CTO" means a decision given in the session prompts. "Spike A/B/C" means `docs/spikes/`.

| ID | Decision | Status | SPEC sections affected |
|---|---|---|---|
| D-001 | Own small Swift signer; no SwiftPasskeyKit | Accepted | §2.2, §3.2, §11 D7 |
| D-002 | No fee-bump; the relay is tx source and fee payer | Accepted | §1 diagram, §4.1, §4.4 |
| D-003 | No inbox `G…` key | Accepted | §3.3, §11 D4 |
| D-004 | Escrow claim uses a claim public key | Accepted, not built | §4.3, §4.5 |
| D-005 | No CloudKit for the hackathon; the relay carries notifications | Accepted; widened by D-065 (no CloudKit at all) | §1, §3.1, §4.1, §6 |
| D-006 | Security invariants stand | Accepted | §7, §8, §4.1 |
| D-007 | `RP_ID` and `TEAM_ID` not yet supplied; the iPad is the test device | Pending input; superseded by D-065 and D-066 | §3.2 |
| D-008 | `soroban-sdk` 28.0.0 and `stellar-accounts` 0.8.0 | Accepted | §3.2 |
| D-009 | OpenZeppelin `stellar-contracts` tag v0.8.0; no release candidates | Accepted | §3.2 |
| D-010 | Client builds the auth digest and challenge; relay only simulates | Accepted | §3.2, §4.1, §4.4 |
| D-011 | Keep the hand-written CBOR decoder | Accepted | §2.2 |
| D-012 | VISION and SPEC frozen; §3.1 edit reverted | Accepted; superseded in part by D-065 (the freeze is lifted for the sections it lists) | §3.1 |
| D-013 | Git repository; `/docs` is the source of truth; no remote yet | Accepted | none |
| D-014 | Address recovery design recorded | Accepted; client half built (D-032), relay index not built; superseded in part by D-066 and D-068 | §3.4 |
| D-015 | Smart account address derives from the full signer set | Correction | §3.2 step 5, §11 P3 |
| D-016 | The passkey signs the auth digest, not the host payload hash | Correction | §3.2, §4.1 |
| D-017 | The host payload depends on the credentials version; testnet records v2 | Correction | §3.2, §4.1 |
| D-018 | Credentials v2 is the target; vectors stay v2 | Accepted | §3.2, §4.1 |
| D-019 | Recovery and multi-device are out of hackathon scope; single signer | Accepted, not built | §3.4 |
| D-020 | RP_ID is the root of trust; the verifier checks neither origin nor rpIdHash | Accepted | §3.2, §8 |
| D-021 | Relay transaction protocol is prepare / submit | Accepted | §4.1, §4.4 |
| D-022 | The client rejects any auth entry that is not exactly the intended transfer | Accepted | §4.1, §8 |
| D-023 | Soneso `stellar-ios-mac-sdk` 3.18.0 supplies the XDR types; the signing path stays our own | Accepted; open question closed by D-026 | §2.2, §3.2 |
| D-024 | The iOS engine is one local package, `HiyKit`, in three modules | Accepted | §2.2 |
| D-025 | Relay v1 server behaviour where D-021 and SPEC 4.4 leave room | Accepted; confirmed by D-027; the App Attest stub is superseded by D-065 | §4.4 |
| D-026 | Keep our own signing path; Soneso's OZ module is only a test oracle | Accepted | §2.2, §3.2 |
| D-027 | The D-025 choices are confirmed | Accepted | §4.4 |
| D-028 | Three-strike rule: a prepared transfer closes after 3 rejected submits | Accepted | §4.4, §8 |
| D-029 | One relay source account for now; sender accounts next session | Accepted | §4.4 |
| D-030 | Onboarding model: no account, the Apple ID is the account, lazy deployment | Accepted; superseded by D-066 | §3.1, §3.4, VISION Act 1 and Act 7 |
| D-031 | Existing-wallet check before creation | Accepted; superseded in part by D-066 (applies to Hiy web only) | §3.4 |
| D-032 | Wallet descriptor in a synchronizable Keychain item | Accepted; superseded in part by D-066 (applies to Hiy web only) | §3.4 |
| D-033 | The client derives its own `C…` address; the relay only cross-checks | Accepted | §3.2 step 5 |
| D-034 | Mac pass: real money, local sample data for the rest | Accepted | §3, §4 |
| D-035 | Mac pass runs on the software passkey; real Touch ID sign-in is UNVERIFIED | Accepted; superseded by D-047 and D-066 | §3.1 |
| D-036 | Mac popover 400 x 652 and window 860 x 752, following the reference app | Accepted | none |
| D-037 | Mac popover is a borderless glass panel; the window is translucent glass | Accepted | none |
| D-038 | Fee sponsorship: managed OpenZeppelin Relayer behind a `RelayerClient` interface | Accepted; the App Attest part is superseded by D-065 | §0, §4.4 |
| D-039 | Claim for people not yet on Hiy: relay-held claim bound to the recipient's phone (option A), as a signed attestation | Accepted | §4.5, D2 |
| D-040 | Escrow expires 24 hours after creation (ledger time); refund after expiry, submitted by a scheduled job | Accepted | §4.3 |
| D-041 | Escrow contract ABI: one drop per payment, optional recipient, permissionless refund | Accepted | §4.3 |
| D-042 | The Hiy relay serves the sponsor interface until the managed relayer key exists | Accepted | §4.4 |
| D-043 | One context rule id per authorization context when signing | Accepted (found on testnet) | §3, §4.3 |
| D-044 | Mac dropdown 424 wide, 194 to 652 tall by content, grows from the menu bar item | Accepted | none |
| D-045 | Onboarding uses the Mac account's name and asks only when there is none | Accepted; the iPhone paragraph is superseded by D-065 | §3 |
| D-046 | Passkey relying party is hiy-passkey.vercel.app, a static file on Vercel | Accepted (testnet) | §3.2 |
| D-047 | New Mac wallets use a Secure Enclave key behind Touch ID; older wallets keep the software key | Accepted; Touch ID signing verified on testnet | §3.1 |
| D-048 | B1: the verb is hiy / hiys / hiying / hiy'd (never "hiyed"); a hiy is one payment | Accepted | Vision, §1 |
| D-049 | B2: product terms are spelled the same in UI, code, API, DB, events, files, tests and docs; GLOSSARY.md is the source; Stellar terms stay in the chain layer | Accepted | none |
| D-050 | B3: retired product terms are sender, table, split, drop, participant, contact/peer, perPersonAmount and anything copied from the reference app | Accepted | Vision, §1, §5 |
| D-051 | B4: one canonical copy source, /shared/copy/en.json, bundled into Swift and checked byte for byte | Accepted | none |
| D-052 | B5: copy keys are feature.screen.element and match the screen that shows them | Accepted | none |
| D-053 | B6: words banned in primary UI copy, allowed only on Details, Receive from outside Hiy and Settings > About | Accepted | none |
| D-054 | B7: "spray" is reserved for a future feature and is not used anywhere but GLOSSARY.md | Accepted | none |
| D-055 | B8: "Hiylife" appears only in onboarding, celebrations and footers, never in code | Accepted | none |
| D-056 | B9: a tag is reserved, never claimed, in code and the API; the button says "Get @{tag}" | Accepted, not built | none |
| D-057 | B10: Mac copy says Touch ID; the future web app says Face ID or fingerprint | Accepted | none |
| D-058 | The glossary rename: drop to claim, app-level transfer to hiy, Sender to Conversation, Split to Hiyve; escrow redeployed; relay schema v4 | Accepted | D-039, D-040, D-041, D-049, D-050 |
| D-059 | One celebration for a sent hiy: a short wave and a soft chime, both optional by system settings | Accepted | D-055 |
| D-060 | The escrow verb `claim` became `accept`; every claim row stores its escrow contract ID; relay schema v5; escrow redeployed (third) | Accepted | D-058 |
| D-061 | The app says hiy, not payment: `Payment*` types renamed; the glossary lint flags "payment" outside the chain layer; "Conversation" is a code-only term | Accepted | D-049, D-050 |
| D-062 | A hiy card leads with the amount; the Mac account name only pre-fills the name screen, which is always shown | Accepted | D-045 |
| D-063 | A hiy to a Hiy user is one direct transfer; the escrow is only for phone numbers not on Hiy; notes ride on the hiy | Accepted | D-041, D-060 |
| D-064 | Hiy tags, passkey-signed relay requests, test-money faucet, saved faces, no addresses in primary flows | Accepted | D-063 |
| D-065 | Platforms: the native Mac app (GitHub Releases, not notarized) and the Hiy web app (PWA); no native iOS or iPadOS app; no paid Apple Developer Program | Accepted; web app not built | D-005, D-007, D-012 |
| D-066 | Wallet keys: Secure Enclave key behind Touch ID on the Mac, WebAuthn passkey on the web; both sign the same format | Accepted; web half not built | D-030, D-031, D-032, D-046, D-047 |
| D-067 | Mac and web users share one relay, the same contracts, tags, faces, hiys, asks, claims, hiyves and bills | Accepted; web half not built | D-066 |
| D-068 | One person on both platforms has two separate wallets; one device per person for the hackathon | Accepted | D-066 |
| D-069 | Ramps: Linq and Koywe sit behind relay adapters shared by both platforms; mocked and shown as test mode for the hackathon | Accepted | D-038 |
| D-070 | Invites are one https link; the page offers "Open in Hiy for Mac" or "Continue on the web" | Accepted, not built | D-065 |
| D-071 | The relay must be hosted on the internet over https before anyone but the developer can use Hiy | Accepted, not built | D-065 |
| D-072 | Android users are served through the web app | Accepted; web app not built | D-065 |
| D-073 | P1: threads are payment-first: two primary actions, Hiy and Ask; plain notes are secondary ("Add a note") | Accepted; Ask not built | D-063 |
| D-074 | P2: glossary: hiyve is a shared space with at least one other person (two is allowed), bill, share, ask; the UI never says "request" | Accepted | D-049, D-058 |
| D-075 | P3: every hiy and ask can carry a text note (up to 280 characters) and a voice note (up to 60 seconds, m4a) | Accepted; voice not built | D-063 |
| D-076 | P4: voice notes are stored by the relay: random 128-bit id, only the two parties may fetch, 1 MB cap, testnet only | Accepted, not built | D-075 |
| D-077 | P5: asks are relay records (open, paid, declined, cancelled); paying an ask is a normal hiy with the ask id attached, and the ask is paid only after that hiy is verified on chain | Accepted, not built | D-073 |
| D-078 | P6: one Touch ID signature opens a 24-hour relay session for non-money actions; every money movement still needs its own signature | Accepted, not built | D-064 |
| D-079 | P7: nothing copied from the reference app's layout: no "N of 3" hosting pill, no chip previews in the sidebar, no message-first composer; our tokens and the honey accent | Accepted | D-050 |
| D-080 | P8: the balance is always on screen, shows only what is true, can be hidden, and rounds down to cents | Accepted | D-073 |
| D-081 | P9: a claim card reads "{amount} is waiting for {name}" until it is accepted, and only then "You hiy'd {name} {amount}" | Accepted | D-062 |
| D-082 | P10: sample data is off in every normal build; a labelled Debug switch turns it on in debug builds only | Accepted | D-034 |
| D-083 | P11: every new UI component is listed in `docs/design/components.md` with its purpose, states and tokens | Accepted | none |
| D-084 | P12: the carried-over items W1 to W20 are recorded where they were done (D-060 to D-064) | Accepted | D-060 to D-064 |
| D-085 | After the payment-first session the iOS target is tagged `archive/ios-app` and removed from main, with the iOS-only files; HiyKit code the Mac uses stays | Accepted, done 2026-12-20 | D-065 |
| D-086 | The web app's relying party for the hackathon is `hiy-passkey.vercel.app`; a permanent domain is chosen before mainnet | Accepted | D-046, D-066 |
| D-087 | The relay is hosted on an always-on host (Railway or Fly.io, the founder chooses) with a persistent volume for SQLite, on the platform's https subdomain, secrets only in the host's secret store; the App Attest gate is replaced by the SPEC section 8 controls in the hosting session | Accepted, not built | D-071 |
| D-088 | iPhone web push works only for Home Screen web apps (iOS 16.4 or later): UNVERIFIED until tested on a real iPhone; live updates while the app is open are enough for the hackathon | Accepted | D-065 |
| D-089 | One person may have two wallets (Mac and web); the documents say "use one device per person"; nothing enforces it | Accepted | D-068 |
| D-090 | The Mac's onboarding has no iCloud states: the platform-passkey branch is removed from the Mac app and the Mac screens never mention iCloud or Keychain | Accepted | D-066 |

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

> Widened by D-065: with no paid Apple Developer Program there is no CloudKit at all, not only for the hackathon.

- **Date:** 2026-12-19
- **Decision:** No CloudKit in the hackathon build. The relay carries notifications between clients.
- **Reason:** CTO override, for scope.
- **SPEC affected:** §1, §3.1 (identity via `fetchUserRecordID`), §4.1 (`SenderEvent` written to CloudKit, silent push), §6. Where those sections say CloudKit, read "relay". Sourcing the user's Apple ID name and photo is not pursued; how it would be done is **UNVERIFIED** and was not researched.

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

> Superseded by D-065 and D-066. There is no native iOS or iPadOS app and no `TEAM_ID`. `RP_ID` is `hiy-passkey.vercel.app` (D-046), used by the web app only.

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

> Superseded in part by D-065 (19 Dec 2026): the CTO authorized rewriting the VISION and SPEC sections that the new platform direction made wrong. Each changed heading carries an "Updated 19 Dec 2026" line. Everything else in both documents stays frozen.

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

> Superseded in part by D-066 and D-068. The synced descriptor in option 1 applies only to Hiy web. The Mac key is device-bound and there is nothing to restore (D-047).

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
- **Status:** read from source in Spike C (`factory/src/contract.rs`). **Confirmed on testnet in Part B:** `predict_address` returned the address that `deploy` then created, 10 USDC sent to that address before it existed was spendable after deployment, and the account's default context rule (id 0) held exactly the one signer. See `docs/e2e-smart-account.md` and `docs/vectors/auth-digest.json`.
- **SPEC affected:** §3.2 step 5 and its diagram line. Closes §11 **P3** ("Smart account derivation helper").

## D-016: The passkey signs the auth digest, not the host payload hash

- **Date:** 2026-12-19
- **Decision (correction):** SPEC §4.1 ("Sign authorization payload hash") and §3.2 are incomplete. The WebAuthn challenge is not the Soroban host's authorization payload hash. It is:
  - `digest = sha256(XDR(AuthDigestPreimage{ account, signature_payload, context_rule_ids }))`
  - `challenge = base64url_nopad(digest)`, 43 characters
  - `signature_payload` is the host's hash of the authorization preimage. Its exact form depends on the credentials version: see D-017.
  - The verifier recomputes the challenge from that digest, so a signature over the bare host payload hash fails.
  - The WebAuthn signature covers `sha256(authenticatorData || sha256(clientDataJSON))`. The signature must be low-S; the Soroban host rejects high-S.
- **Status:** read from source in Spike C (`verifiers/webauthn.rs`, `smart_account/storage.rs`, `soroban-env-host`). **Measured on testnet in Part B** (enforcing simulation against the testnet RPC, which runs the network's host; nothing below was submitted unless stated):
  - Signing the bare host payload hash, as SPEC §4.1 is written, fails with `ChallengeInvalid` (#3114).
  - A high-S signature is rejected by the host function `verify_sig_ecdsa_secp256r1` with "ECDSA signature 's' part is not normalized to low form". This is the host, not the OZ verifier. The earlier open question about the 28.x host is closed: `soroban-env-host` 28.0.2 has the same check in source, and testnet (protocol 30) enforces it on a wasm built with SDK 28.
  - Golden vectors are in `docs/vectors/auth-digest.json`; `relay/src/vectors.test.ts` recomputes every value from the inputs.
- **SPEC affected:** §3.2 and the §4.1 diagram step "Sign authorization payload hash".

## D-017: The host payload depends on the credentials version; testnet records v2

- **Date:** 2026-12-19
- **Decision (correction):** The 32-byte `signature_payload` that the account's `__check_auth` receives, and that D-016 feeds into `AuthDigestPreimage`, is computed by the host as `sha256(XDR(HashIdPreimage))`. Which `HashIdPreimage` depends on the auth entry's credentials type:
  - `sorobanCredentialsAddressV2` (CAP-71): `envelopeTypeSorobanAuthorizationWithAddress { networkId, nonce, signatureExpirationLedger, address, invocation }`. **The signer's address is part of the preimage.**
  - `sorobanCredentialsAddress` (legacy v1): `envelopeTypeSorobanAuthorization { networkId, nonce, signatureExpirationLedger, invocation }`. No address.
  - The client must read the credentials type from the entry and build the matching preimage. It must not assume one.
- **Observed on testnet (2026-12-19):**
  - Testnet runs protocol 30 (stellar-core 30.0.0, RPC 30.0.1).
  - `simulateTransaction` in recording mode returns **v2** credentials by default. With `@stellar/stellar-sdk` 17.5.0 the flag `useUpgradedAuth = false` returns v1.
  - A v2 passkey-signed transfer was submitted and succeeded on chain (golden vectors).
  - A v1 passkey-signed transfer passed **enforcing simulation**. It was not submitted, and there are no golden vectors for v1.
  - Source: `soroban-env-host` 28.0.2 `auth.rs` (`get_signature_payload`, `uses_preimage_with_address`).
- **Open point:** whether the Soneso `stellar-ios-mac-sdk` XDR types cover `sorobanCredentialsAddressV2` and `envelopeTypeSorobanAuthorizationWithAddress` is **UNVERIFIED**. D-010 depends on it. If it does not, v1 is the fallback, and it is still accepted.
- **SPEC affected:** §3.2 and §4.1, which describe a single "authorization payload hash" and mention neither credentials version nor the address binding.

## D-018: Credentials v2 is the target; vectors stay v2

- **Date:** 2026-12-19
- **Decision:** The client builds and signs v2 address credentials (`sorobanCredentialsAddressV2`, host preimage `SorobanAuthorizationWithAddress`). `docs/vectors/auth-digest.json` stays v2 only. A v1 entry is rejected by the client with a typed error.
- **Reason:** CTO. v2 is what testnet records by default (D-017) and binds the signer's address into the payload. v1 is still accepted by the network but the SDK documents it as transitional.
- **SPEC affected:** §3.2, §4.1. Settles the open point in D-017 about which version the client targets. The Soneso type check is in `docs/spikes/D-soneso-v2.md`.

## D-019: Recovery and multi-device are out of hackathon scope

- **Date:** 2026-12-19
- **Decision:** The hackathon build has exactly one signer on one Default context rule (id 0), and no policies. No second device, no recovery signer.
- **Post-hackathon leaning, not decided:** an OZ threshold policy giving 1-of-N spend, so a second passkey does not make both signers required. The constraint behind this is in `docs/e2e-smart-account.md` and the OZ source: with no policies, every signer of a rule must sign.
- **SPEC affected:** §3.4 (second-signer options A and B are not built). Builds on D-014.

## D-020: RP_ID is the root of trust

- **Date:** 2026-12-19
- **Decision:** The on-chain verifier checks neither `origin` nor `rpIdHash` (Part B probes, `docs/e2e-smart-account.md`). The relying party id is therefore the root of trust: whoever the authenticator binds the passkey to is who can sign. The testnet RP_ID may be a subdomain. **The mainnet RP_ID is chosen once and never changed**, because a passkey is bound to its RP id and cannot be moved.
- **Reason:** CTO. Consequence of what the verifier does not check.
- **SPEC affected:** §3.2 step 1 (relying party `hiy.app` is not yet confirmed, see D-007), §8.

## D-021: Relay transaction protocol is prepare / submit

- **Date:** 2026-12-19
- **Decision:** A transfer is two relay calls. `POST /v1/transfers/prepare` builds and simulates a SAC transfer with the relay as source and returns the recorded auth entry. The client verifies it (D-022), signs it, and calls `POST /v1/transfers/submit` with the signed entry. The relay checks the signed entry equals the stored one except for the signature and expiration ledger, re-simulates in enforcing mode, submits and polls. Account deployment goes through the factory only.
- **Reason:** CTO. It matches D-010: the client builds the digest, the relay only simulates and submits.
- **SPEC affected:** §4.1 diagram (`POST /v1/tx/sponsor` is replaced by prepare / submit), §4.4.

## D-022: The client rejects any auth entry that is not exactly the intended transfer

- **Date:** 2026-12-19
- **Decision:** Before signing, the client checks the entry returned by `prepare`: credentials are v2 for our own `C…` address; the root invocation is the canonical USDC SAC, function `transfer`, with `from` = our address, `to` and `amount` equal to what the user confirmed (amount as i128); and there are no sub-invocations. Any mismatch throws a typed error naming the field.
- **Reason:** CTO. The relay is not trusted with what the user signs (D-010, D-006 "no blind signing").
- **SPEC affected:** §4.1, §8.

## D-023: Soneso 3.18.0 supplies the XDR types; the signing path stays our own

- **Date:** 2026-12-19
- **Decision:** `HiyStellar` depends on `Soneso/stellar-ios-mac-sdk` pinned exactly to 3.18.0, for XDR types and the XDR encoder only (credentials v2, the v2 host preimage, ScVal, `SorobanAuthorizationEntry`). The digest, the signature encoding and `InvocationGuard` are our own code, tested against `docs/vectors/auth-digest.json`. No XDR struct had to be written ourselves.
- **Evidence:** `docs/spikes/D-soneso-v2.md`. The v2 types exist, ScVal maps and i128 encode byte-for-byte as the vectors, and the SDK compiles in Swift 6 language mode with 0 warnings and no `@preconcurrency`.
- **Settles:** the open point in D-017 (whether the SDK covers `sorobanCredentialsAddressV2` and `envelopeTypeSorobanAuthorizationWithAddress`). It does.
- **Open question for the CTO:** the SDK also ships an OpenZeppelin smart-account module (`smartaccount/oz/`, about 20,700 lines). Its `OZSmartAccountAuth.computeEntryAuthDigest(... scheme: .preimageV1)` produces the same digest as ours (a HiyStellar test asserts it). We keep our own signing path because it is small, fully covered by our vectors, and what the user's passkey signs should be code we read end to end (D-001, D-010, D-022). The OZ module is used in tests as an independent cross-check. Say so if you would rather depend on it.
- **SPEC affected:** §2.2 (dependencies), §3.2.

## D-024: The iOS engine is one local package, HiyKit, in three modules

- **Date:** 2026-12-19
- **Decision:** `ios/Packages/HiyKit` is a local Swift package with three library modules and no import cycle: `HiyCore` (money, addresses, network configuration) <- `HiyPasskey` (CBOR, COSE, DER, `PasskeySigner` and its two implementations) <- `HiyStellar` (auth digest, signature encoding, `InvocationGuard`, `AuthEntrySigner`, `RelayClient`). The app target links all three. Every target builds in Swift 6 language mode with warnings as errors, so zero warnings is enforced by the build.
- **Where things moved:** the Spike B files left `ios/HiyApp/Passkey/` for `HiyKit/Sources/HiyPasskey/` (D-011's CBOR decoder is now `ios/Packages/HiyKit/Sources/HiyPasskey/CBOR.swift`), the hex and base64url helpers went to `HiyCore`, and `ios/Package.swift` is gone. Run the tests with `cd ios/Packages/HiyKit && swift test`.
- **Network configuration:** `HiyCore` bundles a byte-identical copy of `contracts/deployments/testnet.json`; a test fails if the two drift. That file has no USDC entry, so the Circle testnet issuer and its Stellar Asset Contract are constants in `NetworkConfig`, with a test that re-derives the contract from the issuer with Soneso. `NetworkConfig` refuses the mainnet USDC issuer on testnet.
- **Rename:** the old `WebAuthnAssertion` namespace became `WebAuthnVerifier`, so `WebAuthnAssertion` can be the value a signer returns. Holding one proves a 64-byte low-S signature.
- **Test-only code:** `Tests/HiyTestSupport` finds the vectors and the deployments file from the test's own path, so tests read the real files and keep no copies.
- **SPEC affected:** §2.2 (repo layout).

## D-025: How the relay v1 server behaves where D-021 and SPEC 4.4 leave room

> The App Attest stub in this entry is superseded by D-065: App Attest is not used on any platform. The relay's abuse controls are in SPEC section 8.

- **Date:** 2026-12-19
- **Decision:** The relay is one Node process with Fastify, zod and SQLite (`better-sqlite3`). The API is `docs/relay-v1.md`. The choices that were not already decided:
  - **One account per passkey.** `predict` and `deploy` use a fixed factory salt of 0, so the same passkey always gives the same address, and a second deploy request for it answers with the existing account.
  - **A rejected signature does not spend the prepared transfer.** `entry_mismatch`, `expired_signature`, `simulation_failed` and `network_error` leave it `prepared` and the nonce unspent; the client may submit a corrected entry for 15 minutes. It becomes `pending` when the network accepts the transaction, `success` or `failed` once final. `failed` therefore always means a transaction that was sent.
  - **The relay's source account sends one transaction at a time**, and waits for each to confirm, because its sequence number only advances on confirmation. Throughput is about one transaction per ledger; sender accounts would lift it (not needed for testnet).
  - **Two checks, not one.** The relay compares the signed entry with the one it prepared (everything but signature and expiration) and then re-simulates in enforcing mode. The first stops a wrong entry cheaply and names what differs; the second is what actually runs the account's `__check_auth`. Both are exercised through `/submit` on testnet (`docs/relay-v1.md`, "Verified on testnet").
  - **The policy is code the gateway runs before every call**: `transfer` on the USDC SAC, `deploy` and `predict_address` on the factory, and a transfer `from` only for an account the relay's factory deployed. There is no rule about `to`.
  - **App Attest is a stub** (`HIY_DEV_SKIP_ATTEST`). It is off by default, it logs a warning on each request when on, and in production the process refuses to start with it on and the gate rejects every request.
  - **Limits are in memory**, per process: 120 requests per minute per IP and 30 per minute per account by default.
- **Reason:** These follow from D-002 (the relay pays and sends everything), D-010 and D-022 (the relay is not trusted with what is signed, and does not hold keys), and SPEC 4.4. None changes a SPEC sentence beyond what D-021 already replaced.
- **SPEC affected:** §4.4 (rate limits and policy are now concrete).

## D-026: Keep our own signing path; Soneso's OZ module is only a test oracle

- **Date:** 2026-12-19
- **Decision:** `HiyStellar` keeps its own digest, signature encoding, `InvocationGuard` and signing path. Soneso's OpenZeppelin smart-account module (`smartaccount/oz/`) is not adopted. It is used in tests only, as an independent implementation to compare against: the golden vector (D-023) and, from this session, 200 seeded random inputs (`SonesoDifferentialTests`).
- **Reason:** CTO. About 20,700 lines we did not write would sit on the signing path of every transfer. Our path is small, checked against the on-chain vector, and a second implementation is only needed to catch our mistakes.
- **Settles:** the open question in D-023.
- **SPEC affected:** §2.2, §3.2.

## D-027: The D-025 choices are confirmed

- **Date:** 2026-12-19
- **Decision:** All of D-025 stands: one account per passkey (fixed salt 0); a 15-minute prepared window; a rejected signature leaves the transfer `prepared`; `failed` always means a transaction that was sent; the deploy response `txHash` is nullable. D-028 refines the second-to-last rule (a limit on how often).
- **Reason:** CTO.
- **SPEC affected:** §4.4.

## D-028: Three-strike rule: a prepared transfer closes after 3 rejected submits

- **Date:** 2026-12-19
- **Decision:** After 3 rejected submits on one `preparedId` the relay sets its status to `rejected` and refuses every further submit for it with `409 conflict`, even with a valid signature. `GET /v1/transfers/:preparedId` shows `rejected`. Strikes 1 and 2 leave the transfer `prepared` (D-027). The count is stored, so it survives a restart.
- **What counts as a rejected submit (my reading of the rule; see QUESTIONS in the session report):** `entry_mismatch`, `expired_signature`, `simulation_failed`, and an entry that cannot be decoded or whose expiration does not match the one in the request. These are the client sending something wrong. `network_error` (the relay or the network failed), `rate_limited`, `not_found`, `expired` and `conflict` do not count.
- **Reason:** CTO. A prepared transfer is a free oracle: without a limit anyone holding a `preparedId` can try signatures against the enforcing simulation for 15 minutes.
- **SPEC affected:** §4.4, §8.

## D-029: One relay source account for now; sender accounts next session

- **Date:** 2026-12-19
- **Decision:** The relay keeps a single source account and sends one transaction at a time (D-025). Sender accounts are the next session's work.
- **Reason:** CTO. Throughput of about one transaction per ledger is enough for the demo.
- **SPEC affected:** §4.4.

## D-030: Onboarding model: no account, the Apple ID is the account, lazy deployment

> Superseded by D-066. There is still no sign-up and no server-side account, and deployment is still lazy. But the Apple ID is not the account: on the Mac the wallet key belongs to the Mac, and on the web it belongs to the browser's passkey provider.

- **Date:** 2026-12-19
- **Decision:** There is no sign-up and no server-side account. The Apple ID is the account. The first open asks for one Face ID to create the passkey. The wallet's `C…` address exists immediately and can receive money; deployment stays lazy and happens on the first send. A new device or a reinstall finds the existing wallet (D-031, D-032) and never creates a second one. The only optional question is "What should friends call you?".
- **VISION edits authorized by the CTO for this session, and no others:** the body of section 5 "Act 1" and the body of "Act 7", replaced with the CTO's text. This is the one exception to D-012.
- **Reason:** CTO.
- **SPEC affected:** §3.1, §3.4; VISION Act 1 and Act 7.

## D-031: Existing-wallet check before creation

> Superseded in part by D-066. The existing-wallet check through iCloud Keychain applies to Hiy web only. A Mac has no synced key to look for.

- **Date:** 2026-12-19
- **Decision:** Before offering to create a wallet, the app asks iCloud Keychain for an existing Hiy passkey with an assertion request that uses `.preferImmediatelyAvailableCredentials` and a random challenge. If one exists the app restores that wallet; if the wallet descriptor (D-032) has not arrived yet it waits and retries, and never creates a new wallet.
- **Reason:** CTO. Creating a second passkey for the same Apple ID would leave the user with two wallets and the first one's funds out of sight.
- **SPEC affected:** §3.4.

## D-032: Wallet descriptor in a synchronizable Keychain item

> Superseded in part by D-066. The synchronizable descriptor applies to Hiy web only. It cannot carry a Mac wallet to another device.

- **Date:** 2026-12-19
- **Decision:** The wallet descriptor `{version, credentialId, publicKey, cAddress, network, createdAt}` is stored when the wallet is created, as a generic-password Keychain item with `kSecAttrSynchronizable = true` and `kSecAttrAccessibleAfterFirstUnlock`. It is public data. This is the client half of D-014 (option 1). The relay index by `credentialId` (option 2) stays deferred.
- **Reason:** CTO. D-015 means the address cannot be recomputed from a credential id alone, so the public key has to travel with the passkey.
- **SPEC affected:** §3.4.

## D-033: The client derives its own `C…` address; the relay only cross-checks

- **Date:** 2026-12-19
- **Decision:** The client computes the account address locally from the factory, the verifier, the network, the 65-byte public key, the credential id and the fixed salt 0 (formula in D-015). The relay's `/predict` is a cross-check. A mismatch is a hard error: the wallet is blocked from sending and the client never adopts an address it did not compute itself.
- **Reason:** CTO. The relay is not trusted with where the user's money lives (D-010, D-022).
- **SPEC affected:** §3.2 step 5.

## D-034: Mac pass: real money, local sample data for the rest

- **Date:** 2026-12-19
- **Decision:** The macOS menu bar app (popover and expanded window, from `Hiy-design-assets`) is built with real wallet creation, real balance and a real testnet USDC send through the relay. Senders, threads, voice notes, pins, contacts, groups, bills, add money, cash out, recovery and trusted people have no backend and no decision records yet. They run on local sample data that is labelled as such in the code and in the interface, so every frame in the Mac layouts can be built and navigated. No server or sync is added in this pass. Receive is real for the address and the balance only.
- **Reason:** CTO. The alternatives were to design a sender backend now (a much larger pass with new decisions first) or to build every screen from fixtures with no real send.
- **SPEC affected:** §3, §4 (nothing changes in the spec; the sample data is replaced when the backend is decided).

## D-035: The Mac pass runs on the software passkey; real Touch ID sign-in is UNVERIFIED

> Superseded by D-047 (a real Touch ID key now signs on the Mac) and D-066.

- **Date:** 2026-12-19
- **Decision:** `RP_ID` and a paid-team Associated Domains entitlement do not exist yet, so real passkey sign-in cannot run. The Mac app compiles the platform passkey code for macOS and runs on this Mac with the software signer. Real Touch ID sign-in on the Mac is reported UNVERIFIED, as the iPhone build's Face ID path is.
- **Reason:** CTO. Blocking the whole pass on a domain and a paid team was the alternative.
- **SPEC affected:** §3.1.

## D-036: Mac sizes follow the reference app, not the design frames' 360 / 640 widths

- **Date:** 2026-12-19
- **Decision:** the Mac popover is 400 x 652 and the expanded window is 860 x 752, with a 400 pt sidebar. Height is unchanged. The "Hosting 1 of 3" pill is one line.
- **Reason:** CTO, after comparing with the reference app on this Mac (its expanded window measures 860 pt wide; its popover window about 424 pt wide with chrome). 360 / 640 read as cramped. The frames' content layout is otherwise unchanged.
- **SPEC affected:** none (the sizes come from the design frames, not the SPEC).

## D-037: The Mac popover is a borderless glass panel and the window is translucent

- **Date:** 2026-12-19
- **Decision:** the menu bar popover is a borderless `NSPanel` holding the system's Liquid Glass (`NSGlassEffectView`, macOS 26 and later; a blurred window material before that), with the design's 40 pt corners and no arrow. The expanded window uses the same glass behind its content. Opaque surface fills become faint dark tints so what is behind shows through.
- **Reason:** CTO, comparing with the reference app on this Mac, whose panel is translucent. `NSPopover` cannot do 40 pt corners or drop its arrow.
- **Effect:** the panel closes on Escape, when it loses focus, and on a click outside. Text sits on tints, not solid surfaces, so contrast depends on the wallpaper; the tint is `Theme.Surface.glassTint`.
- **SPEC affected:** none.

## D-038: Fee sponsorship goes through a managed OpenZeppelin Relayer, behind `RelayerClient`

> The App Attest part is superseded by D-065. The relay's own limits remain.

- **Date:** 2026-12-19
- **Decision:** CTO. For the hackathon the app uses OpenZeppelin's managed relayer service for fee-sponsored transactions (send, claim, refund). The app talks to a `RelayerClient` interface, so the service can be replaced by a self-hosted relayer without changing the app.
- **Status of the managed service:** its testnet base URL and a self-serve API key page are documented, but this pass has no key (creating one is an account action that needs the CTO's go-ahead), and the exact managed request paths and how it treats a passkey smart account's authorization entry are unconfirmed (see D-042).
- **SPEC affected:** §0 and §4.4 name relay-side sponsorship with App Attest; this replaces the submission part. App Attest and our own limits remain on the Hiy relay.

## D-039: Claim for a recipient not yet on Hiy is a relay-held claim bound to their phone

- **Date:** 2026-12-19
- **Decision:** CTO (option A of SPEC D2). The relay verifies the recipient's phone and signs an attestation. The escrow contract releases funds only for a valid attestation, received before the drop expires.
- **How it differs from SPEC §4.3/§4.5:** the spec has the sender create the drop with the hash of a claim secret, and the relay stores that secret encrypted. Here there is no claim secret. The drop is created with no recipient, and the claim carries an ed25519 attestation over (contract, drop id, recipient address, valid-until) that the relay signs after a phone code is confirmed. The contract checks the signature and the expiry. The claim expiry is the drop's 24 hours, not 14 days.
- **Trust consequence (more than the spec's "cannot move funds"):** whoever holds the attester key can direct an open phone drop to any address. It cannot touch drops with a known recipient, drops that are claimed or refunded, or funds after expiry. Limit: 24 hours of exposure per drop, testnet key in `relay/.env`. Rotating the attester means redeploying the escrow (no admin, on purpose).

## D-040: Escrow expiry and refund

- **Date:** 2026-12-19
- **Decision:** CTO. A drop expires 24 hours after creation, measured with the ledger timestamp at creation. A claim at or after expiry is rejected by the contract. After expiry the funds can be returned to the sender, and a scheduled job on the relay submits the refund through the relayer. A relayer outage only delays the refund.
- **How it differs from SPEC §4.3:** `reclaim(sender)` needed the sender's signature. `refund(drop_id)` needs no signature, because it can only pay the sender stored in the drop. That is what lets the job refund without the user's passkey.

## D-041: Escrow contract ABI

- **Date:** 2026-12-19
- **Decision:** engineering, within D-039 and D-040. `create_drop(sender, drop_id, recipient?, amount)`, `claim(drop_id, recipient, attestation?, valid_until)`, `decline(...)` (same shape, returns the funds to the sender at once), `refund(drop_id)`, `get_drop`. Every payment that needs an accept step is one drop: a recipient already on Hiy is stored in the drop and claims or declines with their own passkey; a recipient not yet on Hiy is stored as none and needs the phone attestation. The attestation message is `sha256("hiy-escrow-v1" || op || contract strkey || drop id || recipient strkey || valid_until)`, op 1 claim, op 2 decline (`contracts/escrow/README.md`).
- **Open for the CTO:** a plain "send to this address" (the paste-an-address route) stays a direct USDC transfer with no accept step, as built in D-034. Say if that should also go through escrow.

## D-042: The Hiy relay serves the sponsor interface until the managed relayer is configured

- **Date:** 2026-12-19
- **Decision:** engineering, within D-038. `RelayerClient` has two implementations: `HiyRelayerClient`, over the relay in `/relay` (it already sponsors testnet transactions and is the one that can be tested end to end today), and `ManagedRelayerClient`, a typed placeholder that fails closed with `notConfigured` until an API key and the confirmed request paths exist.
- **Reason:** the managed service's key page is an account action, and its paths and its handling of passkey authorization entries are UNCONFIRMED in what could be read. Shipping a guessed client would claim more than was verified.

## D-043: One context rule id per authorization context when signing

- **Date:** 2026-12-19
- **Decision:** engineering. The smart account's `__check_auth` needs `context_rule_ids` to have exactly one entry per authorization context, and every sub-invocation is a context (OZ `ContextRuleIdsLengthMismatch`, error 3014). A plain transfer has one context, an escrow `create_drop` has two (the escrow call and the USDC transfer it pulls), a claim or decline has one. Both signers (`relay/src/smartAccount.ts`, `AuthEntrySigner.swift`) now derive the list from the entry (the default rule 0 for each) instead of a fixed `[0]`.
- **How it was found:** the first real `create_drop` on testnet failed in `__check_auth` with #3014. The fake-chain tests could not show it. `npm run e2e:escrow` now covers it against the real contracts.

## D-044: The Mac dropdown follows the reference app's width and moves like it

- **Date:** 2026-12-19
- **Decision:** CTO. The dropdown is 424 pt wide (was 400) and as tall as its screen needs, between 194 pt and 652 pt. A conversation and a new wallet's home measure themselves (the part that does not scroll plus what the scroll area holds, plus 12 pt above and 18 pt below). Every other screen (onboarding, send, wallet, receive, settings, lists) keeps 652 pt. It opens by growing from a rectangle a tenth of its size under the menu bar item over 0.24 s (fast, easing out) and closes by shrinking back over 0.16 s; a height change animates over 0.2 s with the top edge fixed. With "Reduce motion" on it only fades.
- **Reference measurements:** the reference app's dropdown window reads 424 x 194. In the frames recorded while it opened from a hotkey or cursor it grew from about 44 x 21 to full size in roughly 0.25 s and overshot by 1 pt. The open from its menu bar icon showed no frame animation, so that motion is inside its window and is not matched exactly. Whether its height changes with content was not seen.
- **Why not 194 fixed:** a conversation and the composer do not fit in 194 pt without changing the screen layouts, which the brief rules out.
- **SPEC affected:** none. Supersedes the 400 pt width in D-036.

## D-045: Onboarding uses the account's name and asks for one only when there is none

> The iPhone paragraph is superseded by D-065: there is no native iPhone app. On the web the name is asked, because a browser does not know the person's name.

- **Date:** 2026-12-19
- **Decision:** CTO. On the Mac, after "Your wallet is ready", the display name is the full name of this Mac's user account (System Settings > Users & Groups), the same account the profile picture already comes from. The name question is shown only when the account has no full name (empty, or the same as the login short name). The name is trimmed, capped at the usual limit and kept for the next launch.
- **iPhone:** not built in this pass. The same rule applies there with the device owner's name where the system gives one; iOS gives apps no account picture or full name, so it will usually ask.
- **SPEC affected:** §3 says the name is optional and asked once; this removes the question when the system already knows.

## D-046: The passkey relying party is `hiy-passkey.vercel.app`

- **Date:** 2026-12-19
- **Decision:** CTO. For the hackathon the relying party (`RP_ID`) is `hiy-passkey.vercel.app`, served by a static Vercel project (`web/passkey-domain`). It hosts one file, `/.well-known/apple-app-site-association`, listing `Y4W9MM8549.app.hiy.mac` and `Y4W9MM8549.app.hiy.ios` under `webcredentials`. No backend.
- **Consequence:** a passkey is bound to its RP ID, so a wallet created under this domain cannot move to another one (D-020: the RP ID is the root of trust). The spec's `hiy.app` (SPEC §3.2) is not owned, so it is not used. Moving to a real domain later means new wallets; fine on testnet.
- **Not done:** `rpID` is still `nil` in the Mac app, so the app keeps using the software key (D-035). Turning it on needs the Associated Domains entitlement for `webcredentials:hiy-passkey.vercel.app` on a Mac app signed by the paid team; adding it to the current ad-hoc build would stop the app from launching. Also, Apple expects the file as `application/json`; the first deploy served `application/octet-stream` (the header rule is in `vercel.json` and needs a deploy from the project root).
- **SPEC affected:** §3.2 step 1 (relying party `hiy.app`) is replaced for now.

## D-047: New Mac wallets use a Secure Enclave key behind Touch ID

- **Date:** 2026-12-19
- **Decision:** CTO. The Mac app is signed with a free Personal Team, and Apple allows the Associated Domains capability (needed for a real, iCloud-synced passkey) only to paid teams. So the Mac wallet key is a P-256 key made inside the Secure Enclave with access control `.userPresence` (Touch ID, or the Mac's password as the fallback), kept on this Mac only (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`). The app stores the key's opaque handle in `secure-enclave-passkey.json` (mode 0600), which only this Mac's chip can open.
- **Why this works with no contract change:** the verifier checks the P-256 signature over `authenticatorData || SHA256(clientDataJSON)` and neither origin nor rpIdHash (D-020). `EnclavePasskeySigner` builds the same authenticatorData and clientDataJSON as the software signer, so a signature from the Enclave takes the same path.
- **Which key a Mac uses (`MacPasskeyVault.choose`):** a key file already on disk wins (Enclave first, then software), so an existing wallet is never moved to a new key, which would be a new address. With neither, a Mac with an Enclave uses it; otherwise the software key.
- **Costs:** no iCloud sync or backup (lose the Mac or the file, lose the wallet's key); no entry in Passwords; a Touch ID prompt for each payment, accept and decline. Listing, polling and balance reads do not sign.
- **Verified:** the signer and vault with a software stand-in key; the real Enclave creating a key and reopening it from its handle (unit test run on this Mac). **Verified 2026-12-19:** a real Touch ID signature through the whole app: a create_drop of 20.00 USDC to a phone number signed with the Enclave key, confirmed successful on testnet (ledger 6332873) and logged as sponsored. Not yet exercised with the Enclave key: accept, decline and refund (they use the same signing path).
- **Later:** with a paid team, switch to a real passkey (D-046 domain, Associated Domains) and the Enclave path can go.
- **SPEC affected:** §3.1 says the passkey is an Apple passkey synced through iCloud Keychain; on the Mac this is a device-bound hardware key for now.

## D-048: The verb is "hiy"

- **Date:** 2026-12-19
- **Decision:** CTO (copy and naming brief, B1). The verb is hiy, hiys, hiying, hiy'd, with the apostrophe; "hiyed" is never used. The noun "a hiy" is one payment. "Hiy" is capitalised only as the brand or at the start of a sentence.
- **Enforced by:** the copy lint rejects "hiyed" in any string (Phase 4).
- **SPEC affected:** the VISION's use of "drop" for a payment and "transfer" for a send is read as "hiy" (GLOSSARY.md).

## D-049: Product terms are spelled the same everywhere

- **Date:** 2026-12-19
- **Decision:** CTO (B2). A product term is spelled identically in UI copy, code identifiers, API paths, DB tables and columns, events, file names, tests and docs. `/docs/GLOSSARY.md` is the source of truth. Stellar protocol terms (transfer, auth entry, smart account, SAC) stay in the chain and signing layer and never appear in the UI.
- **Enforced by:** the glossary lint (Phase 4): retired terms in identifiers, paths, events, DB or UI outside the chain layer and the glossary's retired section.

## D-050: Retired product terms

- **Date:** 2026-12-19
- **Decision:** CTO (B3). Retired: sender, table, split (as a product noun), drop, participant, contact and peer, perPersonAmount. Anything copied from the reference app is replaced. The replacements are in `GLOSSARY.md`.
- **Note:** "table" as SQL, "split" as an ordinary verb, "peer" in a code comment and "Contact support" are not product nouns and are not retired.

## D-051: One canonical copy source

- **Date:** 2026-12-19
- **Decision:** CTO (B4); the locations are this repo's. There was no central copy location. The canonical deck is `/shared/copy/en.json`, a flat object of `feature.screen.element` keys to text. `/shared/copy/pending.json` lists the keys whose screens are not built. Swift reads a bundled copy, `HiyCore/Resources/copy-en.json`, through `Copy.text(_:_:)`; a test fails if the bundled file differs by one byte from the canonical one, the same pattern as `testnet.json` (`NetworkConfigTests`) and `colors.json` (`ThemeTests`). The future web app reads `/shared/copy/en.json` directly.
- **Placeholders:** `{name}`, `{amount}`, `{title}`, `{count}`, `{tag}`, `{suggestion}`, `{organizer}`, `{biometric}`. `{biometric}` is "Touch ID" on the Mac (D-057).

## D-052: Copy keys follow the screen

- **Date:** 2026-12-19
- **Decision:** CTO (B5). The repo had no key convention, so the fallback applies: `feature.screen.element` keys, and `FeatureScreenView` for views. Keys shared by every screen (errors, common words) are `error.*` and `common.*`. Platform-only text is prefixed `ios.` or `web.`.
- **Enforced by:** the key-screen lint (Phase 4).

## D-053: Words banned in primary UI copy

- **Date:** 2026-12-19
- **Decision:** CTO (B6). Banned: sender, table, transfer, recipient, wallet address, blockchain, Stellar, USDC, smart account, transaction, hiyed, hive (it is "hiyve"), drop. Allowed only on Details, on "Receive from outside Hiy" (`receive.outside.*`) and on Settings > About (`settings.about.*`).
- **Enforced by:** the copy lint (Phase 4).

## D-054: "Spray" is reserved

- **Date:** 2026-12-19
- **Decision:** CTO (B7). "Spray" is kept for a future feature and is used nowhere except `GLOSSARY.md`. The spray lint fails on any other file.

## D-055: "Hiylife" is marketing copy

- **Date:** 2026-12-19
- **Decision:** CTO (B8). "Hiylife" appears only in onboarding, celebrations and footers. It is never a code identifier.

## D-056: A tag is reserved, not claimed

- **Date:** 2026-12-19
- **Decision:** CTO (B9). Choosing a tag is "reserve" in code and the API, never "claim" ("claim" means a held hiy, GLOSSARY.md). The button reads "Get @{tag}".
- **Status:** not built; the tag screens do not exist yet.

## D-057: Touch ID on the Mac, Face ID or fingerprint on the web

- **Date:** 2026-12-19
- **Decision:** CTO (B10). Mac copy says Touch ID. The web app, when it exists, says Face ID or fingerprint. One canonical line carries `{biometric}`; each platform fills it in, so no key is duplicated per platform.

## D-058: The glossary rename, the escrow redeploy and relay schema v4

- **Date:** 2026-12-19
- **Decision:** CTO (Phase 3 of the copy and naming brief); the choices below were made by the engineer and are listed as QUESTIONS in the session report.
- **What changed.** Every retired product word was renamed in code, API, database, contract, tests and the live docs (names in `docs/GLOSSARY.md`, "Names that changed"). VISION, SPEC, this file and `docs/copy/discovery.md` keep their old words as the record.
- **Escrow vocabulary.** `drop` became `claim`: `create_claim`, `claim`, `decline`, `refund`, `get_claim`, type `Claim`, events `claim_created`, `claim_claimed`, `claim_declined`, `claim_refunded`. The function `claim` (the recipient takes the money) already existed, so "claim a claim" reads oddly; the alternative (`accept`) would have renamed a function the brief did not ask to rename. Open point.
- **Redeploy.** A contract's function names are part of its code, so the rename needed a new contract: `CABFWHCIIV63PQEMV6VZECYITIPNIEGC4LD4DZ4AE2L4PA7NNKW44L5D`, wasm hash `4c14bc6d0a1ffc1731951aa065e2494746f01213cb87e46fff391e9330ae5f21` (10175 bytes), same USDC and attester key. The attestation domain `hiy-escrow-v1` and the message layout did not change, so the attester key and the signed bytes are the same.
- **Retired contract.** `CB3ZG6XBUGLED4CFVEQAHE7I4CT7CNSI2VKZRADMBJXQHSKIEUQTULFO` (wasm `02492fb6...de88f`) is not used any more. Testnet money still locked in it from earlier testing can be refunded by anyone after its 24 hours.
- **Relay.** `/v1/drops/*` is `/v1/claims/*` and `/v1/transfers/*` is `/v1/hiys/*`, with no alias (nothing outside this repo calls them). Schema v3 to v4 renames the tables, columns and indexes and rewrites the stored `kind` and `params_json` values, keeping every row (`store.test.ts`, "migrates a v3 file to v4"). Idempotency replays of a call prepared before the migration answer as a conflict, because the request hash includes the kind; prepared calls live minutes, so this was accepted.
- **Kept on purpose.** The Stellar `transfer` call and the types that build it (`TransferIntent`, `TransferParams`, `fundingTransfer`), `payment` in app type names (`PaymentCard` and others), and SwiftUI `Group` and `GroupedList`.

## D-059: The sent-hiy wave and chime

- **Date:** 2026-12-19
- **Decision:** CTO (Phase 5 of the copy and naming brief). When a hiy is sent, the success screen shows two soft rings growing out of the tile for 0.8 seconds, and plays one soft system chime (Glass, at 40% of the system sound volume).
- **Reduce Motion.** With Reduce Motion on, no wave is drawn; the tile and the words are the whole message.
- **Sound.** The chime follows the system setting "Play user interface sound effects" (`com.apple.sound.uiaudio.enabled` in the global domain; unset means on). The key name and that macOS honours it are from public references and were not checked by switching the setting on this machine.
- **Not built.** The honeycomb waits for the hiyve screens, which do not exist yet.
- **Where.** `Logic/SuccessFeedback.swift` (the rules, the chime), `Views/SuccessWave.swift` (the rings, the test hook `hiyChime`), `SentScreen` in `Views/SendViews.swift`.

## D-060: The escrow verb is `accept`; claim rows remember their contract

- **Date:** 2026-12-19
- **Decision:** CTO (brief W2). The contract function `claim` is `accept`; `ClaimState::Claimed` is `Accepted`; the event `claim_claimed` is `claim_accepted`; the relay route `/v1/claims/claim` is `/v1/claims/accept`; the prepared kind `claim-claim` is `claim-accept`. The attestation domain separator (`hiy-escrow-v1`) and op bytes (0x01 accept, 0x02 decline) did not change, so the relay attester key is reused.
- **Contract IDs.** Third escrow (current): `CDVGB3Y6SWG4YYTL33L3BJ5EGDNG7SOG37WWXEZFG4AREWODXNDCYLJH`, wasm `9fe2686488d0ea23bd12913512ddc7454ee2641279bd6b95d795133e6b4242fa` (backup in `contracts/deployments/wasm/`). Retired: first `CB3ZG6XBUGLED4CFVEQAHE7I4CT7CNSI2VKZRADMBJXQHSKIEUQTULFO` (two open phone claims of 50 and 20 test USDC when retired), second `CABFWHCIIV63PQEMV6VZECYITIPNIEGC4LD4DZ4AE2L4PA7NNKW44L5D`.
- **Relay schema v4 to v5.** `claims.escrow_id` (NOT NULL) is added and backfilled with the first escrow's ID for rows that existed; state `claimed` becomes `accepted`; kinds are renamed. A claim on a retired contract is refunded by its stored contract ID by the refund job and is never reconciled against the new contract. Tested: a v4 file migrates with every row kept, and a refund goes to the stored contract.
- **Kept.** `decline` and the known-recipient path stay in the contract even though the app no longer uses them for Hiy users (W1, Part A). Removing them would need another redeploy; they are listed as a QUESTION.

## D-061: The app says hiy, not payment

- **Date:** 2026-12-19
- **Decision:** CTO (brief W3). `PaymentCard`, `OutgoingPayment`, `PaymentsRepository`, `RelayPaymentsRepository`, `PaymentNotes` and the rest became `HiyCard`, `OutgoingHiy`, `HiysRepository`, `RelayHiysRepository`, `HiyNotes` and so on, with files renamed. "payment" is now a retired word for the glossary lint everywhere except the chain layer (HiyStellar, contracts, relay chain code, scripts, docs). The notes file on disk is `hiy-notes.json` (it was `payment-notes.json`; testnet notes written before this are not carried over).
- **Kept.** The design canvas names one radius token `paymentCard`; the bundled `colors.json` must stay byte-equal to it, so `Theme.Radius.hiyCard` reads that token and its line is marked `legacy-names:line`.
- **Conversation** is a code-only term (see GLOSSARY): a list row is a face or a hiyve.

## D-062: Amount first on a hiy card; the Mac name is a suggestion

- **Date:** 2026-12-19
- **Decision:** CTO (briefs W4, W5). A hiy card shows the amount as its largest line, the sentence "You hiy'd {name}" or "{name} hiy'd you" under it, then the note. A hiy held for someone not on Hiy reads "{amount} is waiting for {name}" until they accept. The Mac account's name now only pre-fills the name screen, which is always shown and can be edited or skipped; nothing is saved unseen. This replaces the auto-submit of D-045.

## D-063: A hiy to a Hiy user is one direct transfer

- **Date:** 2026-12-19
- **Decision:** CTO (brief W1, Part A). A hiy to someone on Hiy is one USDC transfer signed with the sender's passkey: no escrow, nothing to accept or decline, the money is there at once. Only a phone number not on Hiy still goes through the escrow (24 hours, attested claim, refund). This replaces the accept-or-decline step D-041 gave to Hiy users.
- **Relay.** `POST /v1/hiys/prepare` takes an optional `reason` (a note, 1 to 280 characters, no control characters; part of the idempotency hash, stored in the row's `params_json`, so there is no schema change). `GET /v1/hiys?account=` lists the direct hiys the account sent or received (sent to the network, pending or success), with note, idempotency key and transaction hash, so the receiver sees them and the sender sees them after a relaunch. The listing is public data on a public testnet, like `GET /v1/claims`.
- **Mac.** `HiyRoute.hiyAccount` is sent as a plain hiy; `usesEscrow` is true only for a phone. A sent card and the relay's record of it share one id (`direct-<idempotency key>`), so a hiy is never shown twice. A received direct hiy has the status `received` ("Received"); the balance is read again when one arrives after the first read.
- **Kept.** The contract's `decline` and known-recipient `create_claim` are unused by the app but kept (a redeploy would be needed to remove them); listed as a QUESTION.
- **Live check.** `npm run e2e:escrow`: A hiys B as a direct transfer, B hiys A back, both see it in the list, the escrow holds nothing for it; the phone-claim, wrong-address, replay and early-refund cases still pass. Direct hiy transaction `ac64ce4c97cda4156560354e5e1371150afc638b96cae0796b40afc3748a70fd`.

## D-064: Tags, signed requests, faucet, faces
- **Decision:** CTO (brief Part B, W13/W15/W16/W18/W19/W20). A person is found by an exact `@tag` or a full phone number, never by address or by prefix search.
- **Tags.** Lowercase `[a-z0-9_]{3,20}`, optional leading "@", reserved words refused, exact lookup only (`GET /v1/tags/:tag`, `GET /v1/tags?address=`), per-IP rate limits. A tag can be changed once per 30 days (the first reserve is not a change); a released tag is locked for everyone for 30 days.
- **Signed requests.** Writes (`tag.reserve`, `tag.change`, later `session.open`) carry a WebAuthn assertion over SHA-256 of `hiy-signed-v1\n{action}\n{address}\n{subject}\n{nonce}\n{expiresAt}`. The relay requires UP and UV, proves the key belongs to the address (stored key, or the predicted address of the key), accepts each nonce once and a lifetime of at most 300 s.
- **Faucet.** `POST /v1/faucet {account}` sends 20 test USDC once per address, with per-IP and daily caps. Testnet only: configuration refuses it in production. Offered as "Add money" during onboarding.
- **Faces.** The Mac remembers people it has hiy'd (name and tag/phone) in `faces.json` and offers them first when choosing a payee. A pasted address is never remembered and exists only in DEBUG builds.
- **Copy lint.** `address`, `testnet`, `mainnet` and `request` are now banned in screen text (keys under `debug.` are exempt). Schema version 6 adds `tags`, `released_tags`, `signed_nonces`, `faucet_grants`.
- **Live check.** `npm run e2e:tags` passed, including a faucet transaction `f28b4fbe6c2d04e2539a15057be2020ed7fe3adb3e8f39e7c7a35effadb99aaf`.

## D-065: Platforms: Hiy for Mac and Hiy web; no native iOS or iPadOS app

- **Date:** 2026-12-19
- **Decision:** CTO (platform direction, point 1). Hiy ships on two surfaces:
  - **macOS:** the native Hiy app ("Hiy for Mac"), distributed through GitHub Releases. It is not notarized (no paid Apple Developer Program), so first launch needs System Settings > Privacy & Security > "Open Anyway".
  - **iPhone, Android and any non-Mac computer:** the Hiy web app in the browser, installable as a PWA. iPhone uses Safari; Android uses Chrome.
  - There is **no native iOS or iPadOS app**. Without the paid program there is no TestFlight, no APNs push, no CloudKit, no Associated Domains and no App Attest.
- **Reason:** the paid program is not available. Everything on that list needs it, and the Mac app can live without it (D-047), but a distributable iPhone app cannot.
- **Status:** the Mac app is built for testnet. It is not yet published on GitHub Releases. The web app is **not built**; only the static passkey-domain file exists (`web/passkey-domain`, D-046).
- **Supersedes:** the iPad test device and `TEAM_ID` (D-007); the iPhone paragraph of D-045; the App Attest stub (D-025, D-038); the freeze on VISION and SPEC (D-012), for the sections listed under "Updated 19 Dec 2026". It widens D-005 to "no CloudKit at all".
- **Not changed (code):** the `ios/HiyApp` target and the iOS-facing parts of `HiyKit` stay in the repository. This session changes documents only. They are not a shipped product. What to do with them is listed as a QUESTION.
- **Documents:** `docs/PLATFORMS.md` is the source of truth for this and D-066 to D-072.
- **SPEC affected:** 0, 1, 2.1, 2.3, 8, 10, 11. VISION 1, 7.

## D-066: Wallet keys: a Touch ID key on the Mac, a passkey on the web

- **Date:** 2026-12-19
- **Decision:** CTO (point 2).
  - **Mac:** a Secure Enclave P-256 key behind Touch ID, with the Mac's password as the fallback (D-047). It is device-bound: no iCloud sync and no restore on a new Mac. The onboarding headline is "No sign-up. Just your Touch ID."
  - **Web:** a WebAuthn passkey: iCloud Keychain on iPhone, Google Password Manager on Android. The testnet relying party ID (`RP_ID`) is `hiy-passkey.vercel.app` (D-046). A permanent domain has to be chosen before real users, because a passkey is bound to its domain for good.
  - Both produce the same signature format for the same smart-account contracts: P-256 over `authenticatorData || SHA256(clientDataJSON)`, which the verifier checks without looking at the origin or the rpIdHash (D-020).
- **Words:** "passkey" means the web key. "Touch ID key" means the Secure Enclave key on the Mac. See GLOSSARY.
- **Consequences:** the web app has to be served from `hiy-passkey.vercel.app` or a subdomain of it, because a WebAuthn `RP_ID` must be the page's own domain or a parent of it. Choosing the permanent domain is a blocker for real users, not for the hackathon.
- **Supersedes:** D-030 (the Apple ID is the account), D-031 and D-032 for the Mac, D-035. D-047 is kept and is now the Mac rule, not a stopgap; its "Later" line (switch to a synced passkey with a paid team) only matters if a paid program ever exists, and is not planned.
- **SPEC affected:** 3.1, 3.2, 3.4. VISION 5 Act 1 and Act 7.

## D-067: Mac and web users share everything

- **Date:** 2026-12-19
- **Decision:** CTO (point 3). Both platforms talk to one relay and the same contracts. Tags, faces, hiys, asks, claims, hiyves and bills are the same objects on both. A Mac user can hiy, ask and share a hiyve with a web user and the other way round.
- **Reason:** the smart account only sees a P-256 signature (D-066), so the platform of the signer does not matter to the chain or to the relay.
- **Status:** the Mac half works against the relay today. The web half is not built, so cross-platform use is **UNVERIFIED** until it exists.
- **SPEC affected:** 1.

## D-068: Two wallets for one person on both platforms

- **Date:** 2026-12-19
- **Decision:** CTO (point 4). A person who uses Hiy on a Mac and on a phone gets two separate wallets, because the Mac key cannot sync to a phone. Hackathon guidance: one device per person.
- **Future (planned, not decided in detail):** add a phone passkey as a second signer on the same smart account. D-015 already makes the address depend on the full signer set, so that needs a design for how the address stays one address. Not built.
- **SPEC affected:** 3.4.

## D-069: Ramps are relay adapters shared by both platforms; mocked for the hackathon

- **Date:** 2026-12-19
- **Decision:** CTO (point 5). Linq (Nigeria, NGN) and Koywe (Latin America) sit behind relay adapters that both platforms use. For the hackathon both are mocked and shown as test mode on both. Open items are unchanged: Koywe Stellar support (the blocker for real LatAm ramps), and Linq partner docs and rate card (SPEC 11 P1, P2, D5).
- **SPEC affected:** 5, 10, 11 (no change to the open items).

## D-070: One https invite link

- **Date:** 2026-12-19
- **Decision:** CTO (point 6). An invite is one https link. The page it opens offers "Open in Hiy for Mac" (the `hiy://` scheme) or "Continue on the web". This replaces Universal Links, `MFMessageComposeViewController` and iOS-only deferred links.
- **Status:** the Mac registers `hiy://` (D-096). No invite page exists yet.
- **SPEC affected:** 6.1.

## D-071: The relay must be hosted over https

- **Date:** 2026-12-19
- **Decision:** CTO (point 7). The relay has to run on the internet over https before anyone other than the developer can use Hiy. `127.0.0.1` is for development only. The web app cannot talk to a local relay at all.
- **Status:** not built. The host, the domain and the production secrets handling are open (QUESTIONS).
- **SPEC affected:** 1, 10.

## D-072: Android is served through the web app

- **Date:** 2026-12-19
- **Decision:** CTO (point 8). Android users use Hiy web in Chrome, installed as a PWA. This replaces VISION's "Android users are not served in the first release" and SPEC 11 D1 ("Apple-only first").
- **Status:** the web app is not built, so no Android user can use Hiy yet.
- **VISION affected:** 3, 9 (item 1). **SPEC affected:** 11 D1.

## D-073 to D-084: the payment-first brief (P1 to P12)

- **Date:** 2026-12-19
- **Decision:** CTO. The Mac app is payment-first. The table rows above are the decisions; this entry records the detail the rows leave out.
- **D-073 (P1).** A thread's header has the face (or faces), the name and the @tag, and two actions: Hiy (filled) and Ask (outlined). The Ask button is hidden until asks exist (D-077). A plain note is a quiet "Add a note" line under the thread. The message-first composer with its voice, record and plus icons is gone.
- **D-074 (P2).** *hiyve:* a shared space with at least one other person, so a hiyve of two is allowed. *bill:* an amount split among a hiyve's members. *share:* one member's part. *ask:* a request for money, as noun and verb. The screen never says "request" (the copy lint enforces it, D-064).
- **D-075 (P3).** A text note is up to 280 characters (built with the hiy, D-063). A voice note is up to 60 seconds, recorded as m4a. Both may travel with a hiy or an ask.
- **D-076 (P4).** The relay stores voice notes. An upload returns a random 128-bit id. Only the two parties may fetch one, checked against a session (D-078). At most 1 MB. Testnet only: production needs encryption at rest, which is not built.
- **D-077 (P5).** An ask is an off-chain relay record with the states open, paid, declined and cancelled. Paying an ask is an ordinary hiy that carries the ask's id. The ask becomes paid only after the relay verifies that hiy on chain: it succeeded, it is canonical USDC, and it is from the payer, to the asker, for the asked amount.
- **D-078 (P6).** The person signs once with Touch ID (`session.open`, D-064). The relay answers with a 24-hour session token bound to the wallet address, revocable. The token covers non-money actions (listing, voice notes, declining, cancelling). Every money movement still needs its own Touch ID signature.
- **D-079 (P7).** Removed from the reference app's look: the "N of 3" hosting pill, chip-style message previews in the sidebar, the message-first composer. Cash App branding is never used. Colours and sizes come from our tokens; the honey accent is `Theme.Accent.honey` until the design canvas has a token for it.
- **D-080 (P8).** The balance is the largest thing at the top of the sidebar, labelled "Your Hiy", with "Add money" and "Cash out". It is on screen in every view: the large header in the window's sidebar and on a new wallet's home, a compact pill above every screen of the menu bar dropdown, and the first line of the menu bar's right-click menu. States are truthful: the first read shows a skeleton, never $0.00; a read in progress keeps the last value and says "Updating..."; a failed read keeps the last confirmed value and says "As of {time}"; a failed first read shows no amount. A tap hides it as four dots; the choice is remembered across launches. Amounts on the amount sheet and in the Details are always shown. Money is `Int64` base units, shown with two decimals rounded down (1.2345678 is $1.23). A rise or fall animates briefly, and not at all with Reduce Motion. "Add money" opens "Receive from outside Hiy", which has the test-money faucet (D-064). "Cash out" opens the mocked Linq and Koywe flow, marked "Test mode" (D-069).
- **D-081 (P9).** Until the other person accepts, a claim reads "{amount} is waiting for {name}". Only then does it read "You hiy'd {name} {amount}".
- **D-082 (P10).** `sampleDataOn` is false at launch. The switches that turn it on (Settings and the empty home) exist only in debug builds, labelled "Debug: ...".
- **D-083 (P11).** The list is `docs/design/components.md`. A component is added to it in the same change that adds it to the code.
- **D-084 (P12).** W1 is D-063, W2 and W3 and W4 and W5 are D-060 to D-062, W13 and W15 and W16 and W18 and W19 and W20 are D-064.

## D-085 to D-089: answers to the platform report

- **Date:** 2026-12-19
- **D-085.** After the payment-first session, tag the then-current commit `archive/ios-app`, then remove the iOS target and the iOS-only files from main. Keep every part of `HiyKit` the Mac uses. **Done 2026-12-20:** the tag is on the merge of `fix/production-hardening` (all suites green there), `ios/HiyApp/` and the `HiyApp` target are gone from `ios/HiyApp.xcodeproj` (the project file keeps its name; it builds only `HiyMac`), and the project defaults now say macOS 14. `HiyKit` is untouched: `HiyOnboardingUI` is still used by the Mac, and the package still lists iOS as a platform, which costs nothing. `docs/spikes/B-passkey-ios.md` describes the retired target; see the tag.
- **D-086.** For the hackathon the web app is served from `hiy-passkey.vercel.app` (D-046). A permanent domain is chosen before mainnet, because passkeys are bound to their domain.
- **D-087.** Hosting: Railway or Fly.io (the founder chooses), always on, with a persistent volume for the SQLite file, on the platform's own https subdomain. Secrets live only in the host's secret store. The App Attest gate is replaced by the SPEC section 8 controls in the hosting session, not before.
- **D-088.** Web push to an iPhone needs the web app added to the Home Screen (iOS 16.4 or later). UNVERIFIED until tried on a real iPhone. Live updates while the app is open are enough for the hackathon.
- **D-089.** Two wallets for one person are allowed. The documents advise one device per person. Nothing enforces it.

## D-090: The Mac's onboarding has no iCloud states

- **Date:** 2026-12-19
- **Decision:** CTO (answer 7). Checked in Part C what the Mac build does with the iCloud states of the onboarding machine. Findings: `MacEnvironment.rpID` was a constant `nil`, so the platform-passkey branch (`PlatformCredentialProbe`, `PlatformPasskeyRegistrar`, `KeychainDescriptorStore`, `PlatformPasskeySigner`) never ran and is now removed from the Mac app. The vault is the Mac's probe and registrar, so `iCloudKeychainOff` can never be reached. `waitingForICloud` can be reached only when the key exists but the descriptor file does not. It used to say "on its way from iCloud", which is false on a Mac; it now says Hiy found a key but not its wallet, and offers Try again and Contact support. `descriptorConflict` no longer mentions iCloud.
- **Kept:** the states stay in the shared `HiyOnboarding` machine, because the web passkey flow needs them (D-066). The iOS screens that use them go with the iOS target (D-085).
- **Copy:** removed `onboarding.keychain.tile`, `.body`, `.hint.path`, `onboarding.syncing.tile`, `.body`; the iOS-only keychain title became `ios.onboarding.keychain.title`; added `onboarding.missing.title` and `.body`.

## D-091: Hiyves are members-only; a bill is paid back with a hiy

- **Date:** 2026-12-19
- **Decision:** A hiyve is 2 to 12 Hiy accounts. Everything about it is visible to members only, and a non-member gets the same 404 as for a missing one. A bill is an amount the creator paid, divided evenly (`shareEvenly`, the remainder one base unit each to the first addresses in sorted order). Each other member pays the creator with a normal hiy that carries `billId`, for exactly their share. A share counts as paid only once that hiy succeeded on chain with the exact payer, creator and amount, and the bill settles exactly once. No new money path: the relay still sends nothing the payer did not sign.
- **Why:** reuses the one signed-transfer path (no new contract, no custody), and what the chain says decides what is paid.

## D-092: Sender accounts so many hiys can be sent at once

- **Date:** 2026-12-19
- **Decision:** The relay sends every transaction from a source account, and one account can have one transaction in flight. Five funded testnet sender accounts (`RELAY_SENDER_SECRETS`) are leased one per in-flight transaction, first come first served, and handed back however the transaction ends. The faucet keeps the relay account (it is the USDC sender). Without sender accounts nothing changes.
- **Live:** five share payments at the same moment, five sources, no sequence error, about 4.5 s in total (`npm run e2e:hiyve`).

## D-093: How hiyves look and work on the Mac

- **Date:** 2026-12-19
- **Decision:** A hiyve is a conversation with its people as a honeycomb (2 to 12 cells, filled with honey as people pay, one pulse when the bill settles, none with Reduce Motion). "Start a hiyve" takes a name and people who are on Hiy (people this Mac has hiy'd, or by @tag); phone numbers cannot be in one. "Share a bill" is for what this wallet already paid: a title, a total, who shares it; the relay's even division is previewed with the same arithmetic. A share is paid with the ordinary amount sheet, amount and note fixed, the hiy carrying the bill id; the card turns only when the relay reads the payment from the chain. Settled is shown once per bill, and only when the app sees it settle (a bill already settled when first read is not news).
- **Done later (D-094 session):** Hiy and Ask started from inside a hiyve choose among that hiyve's other members (`HiyveMemberPicker`), not the global people search.
- **Not done:** the sample hiyves (Flat 4B, Sunday lunch) remain under Sample data.

## D-094: The relay is hosted on Railway (testnet), in development mode

- **Date:** 2026-12-20
- **Decision:** One Railway project `hiy-relay`, one service `relay`, one volume `relay-volume` at `/data` (SQLite and backups), on Railway's own https domain. No databases or add-ons. The Mac app points at it by default; `HIYRelayURL` overrides it. Details and the runbook are in `docs/ops/hosting.md`.
- **Superseded by D-095** (production mode, no development flag). Originally:  the App Attest gate is a stub that rejects every request when `NODE_ENV=production`, and the faucet is off in production. So the hosted testnet relay runs `NODE_ENV=development` with `HIY_DEV_SKIP_ATTEST=true`. What still protects it: signed requests, rate limits, per-address and daily caps, testnet funds only. The dev one-time code is off, so claiming a hiy sent to a phone number is unavailable until an SMS provider exists. Before any mainnet use, App Attest must be real (this decision is then reversed).
- **Backups:** the relay copies its database to `/data/backups` every 6 hours and keeps the newest 4. Downloading one needs a registered SSH key (an account setting, not done).
- **Also in this session:** Hiy and Ask inside a hiyve pick a member of it; the Settings placeholders (notifications, permissions, recovery, search) each say one honest line ("coming after the hackathon").

## D-095: The App Attest stub is gone; the hosted relay runs in production mode

- **Date:** 2026-12-20
- **Decision:** CTO. The App Attest gate and its setting (`HIY_DEV_SKIP_ATTEST`) are removed from the relay, because a gate that rejects everything or accepts everything is not a control (this supersedes D-065's stub and the development mode of D-094). The hosted relay runs `NODE_ENV=production`. `NODE_ENV` now defaults to production. Testnet-only features are switched on by `HIY_NETWORK=testnet` and by nothing else; the test-money faucet route does not exist (404) without it. The development one-time-code sender stays refused in production.
- **Errors in production:** an unexpected exception is a plain 500 with no detail; the text of a failed call to the network is kept in the log and left out of the answer (a transaction hash and the contract's own reason are still shown).
- **Audit:** every registered route is a `/v1` API route or `/health`; no debug, admin, metrics or dev route exists, and the tests read the route table and check that guesses at such paths answer 404 in production.
- **Railway:** `railway.json` was not being read (no health check path on the service). The settings moved to Infrastructure as Code; the health check path is `/health`.
- **Open:** without App Attest the API is open to anyone who finds the URL. That is acceptable only because it is testnet; real device attestation is needed before any real network.

## D-096: `hiy://` links and the downloadable Mac build

- **Date:** 2026-12-20
- **Links:** the Mac app registers the `hiy` scheme. `hiy://open` opens the popover. `hiy://send?to=@tag&amount=12.50&reason=Dinner` and `hiy://ask?from=@tag&amount=12.50&reason=Dinner` open the amount sheet for that person, filled in. A link only opens a screen: it never sends, asks or signs, and the person still reviews and confirms with Touch ID. A tag that cannot be a tag, an unknown action or another scheme is ignored; an amount that the sheet cannot take (zero, more than two decimals, more than seven whole digits) or an empty reason is dropped and the sheet still opens; a reason is cut to 140 characters and loses control characters. A tag the relay does not know, or a failed lookup, opens the "who" screen. A link that arrives before the wallet is ready waits for it. A link never overwrites an amount already typed. Parser and model tests: `DeepLinkTests`, `AppModelDirectoryTests`.
- **Build:** `ops/release/build-mac.sh` makes an ad hoc signed, universal, sandboxed disk image (.dmg, with an Applications shortcut) and a checksum. No notarization (no paid program), so the first launch needs "Open Anyway". Publishing to GitHub Releases is done by the founder (`docs/releasing.md`); the repository has no remote.
- **Unverified:** the disk image on a second Mac (`docs/second-mac-test.md`), and `open hiy://...` resolving to the app system-wide from an installed copy.

## D-097: Releases stay ad hoc signed, and a release must keep the code identity of the last one

- **Date:** 2026-12-20
- **Why:** a new version that cannot open the wallet key loses the money in it for good (D-019). The evidence is in `docs/ops/upgrade-safety.md`: the key blob loads in any process; the container is guarded by an owner record that, for an ad hoc app, is the signing identifier alone; the published v0.1.0 and v0.1.1 (different build hashes) opened the same wallet, tag and history on this Mac.
- **Decision:** CTO. Keep ad hoc signing with the identifier `app.hiy.mac`. No self-signed or Developer ID certificate until an upgrade test from the last ad hoc release has been run, because that moves the app to a new owner category. `ops/release/check-identity.sh` stops a build whose identifier, signing kind, team, bundle id or entitlement names differ from `ops/release/identity-baseline.txt`. The upgrade test in `docs/releasing.md` is required for every release.
- **Open:** a wallet first made by an ad hoc build on a Mac that never ran a development build was not tried (second Mac). Releases carry `get-task-allow`; removing it waits for its own upgrade test.

## D-098: No plain note box in real conversations

- **Date:** 2026-12-20
- **Why:** a plain note is saved on the sender's Mac only; nobody receives it, and the box looked as if they would.
- **Decision:** CTO. Real conversations have no box. Notes and voice notes on a hiy or an ask stay. The box returns with encrypted chat. The sample conversations (debug builds, sample data on) keep it.

## D-099: A hiy or an ask arriving plays a chime and shows a notification

- **Date:** 2026-12-20
- **Decision:** CTO. From the existing polling: a received hiy (settled, or waiting to be accepted) or an ask for this wallet, first seen after the first read, plays the soft chime (the system's sound setting applies) and posts a local notification ("{name} hiy'd you {amount}", "{name} asked you for {amount}"), unless the app is the one in front. No push service. Permission is asked for after the first hiy sent or received, never at launch; Focus and Do Not Disturb are the system's. Clicking a notification opens the popover.
- **Limit:** nothing arrives while the app is closed. Real push needs the paid Apple Developer Program.

## D-100: Automatic updates and encrypted chat come after the hackathon

- **Superseded in part:** automatic updates were built on 2026-12-20, see D-102 (below). Encrypted chat stays after the hackathon.

- **Date:** 2026-12-20
- **Decision:** CTO. Sparkle updates (a new signing key, a new dependency) and end-to-end encrypted chat are post-hackathon. `docs/plans/chat-and-updates.md` keeps the plan. Until then a tester downloads each release by hand. Chat through iCloud (CloudKit, the way Hoy does it) is not possible without the paid Apple Developer Program.
- **Note:** the repository was made public on 2026-12-20 (it was private when this was written down), so a feed on `raw.githubusercontent.com` would reach testers; that is no longer a reason to wait.

## D-101: The dropdown opens on the list of chats; a received hiy joins the chat with that person

- **Date:** 2026-12-20
- **Why:** a tester on v0.1.2 saw only the hiys they sent. A hiy received from someone this Mac had paid was filed under a second chat named by the sender's wallet, while the chat that opened held only the sent ones. The relay's own list was correct (checked against the hosted relay: both directions listed). The relay also stamps a direct hiy in milliseconds, which the app read as seconds.
- **Decision:** CTO. (1) Every hiy with a wallet, sent or received, goes in one chat: the name remembered when this Mac sent, else a remembered face, else the wallet's tag from the relay ("@zoobz"), else the short address. (2) The dropdown opens on a home list (balance, Hiy and Ask, every chat), not on one person's chat; a chat's back button returns to it, and opening the dropdown from the menu bar starts there. Ask from the home list opens the person chooser for an ask. (3) Test money from Friendbot is a "Friendbot hiy'd you $10" card in its own chat and a "From Friendbot" line in the wallet history, never a wallet address. This Mac keeps the grants (the relay has no list of them), so it is not shown on a second Mac or after a reinstall.
- **Open:** the relay still stamps direct hiys in milliseconds; the app converts. Faucet grants could be listed by the relay later.

## D-102: Automatic updates with Sparkle, starting with 0.1.4 (replaces the update half of D-100)

- **Date:** 2026-12-20
- **Why:** testers were downloading a disk image for every fix.
- **Decision:** CTO. The app checks `appcast.xml` on `main` (raw.githubusercontent.com/davedumto/hiy) every hour and at launch, downloads a newer version in the background, checks its signature, and installs it when the app quits. A popover banner ("Hiy 0.1.5 is ready", Restart to update) and the menu item "Restart to Update" install it at once; "Check for Updates…" in the menu asks now. An update is accepted only if it is signed with the private half of the key whose public half is `SUPublicEDKey` in the Info.plist; the private half lives only in the login keychain of the Mac that publishes (account `hiy`) and is never committed, printed or put in CI. Build numbers are the UTC time (`CFBundleVersion`), because the updater compares those.
- **What changed in the code identity:** the entitlements gain `com.apple.security.temporary-exception.mach-lookup.global-name` for Sparkle's two helper services (`app.hiy.mac-spks`, `-spki`), as a sandboxed app needs. The signing identifier is still `app.hiy.mac`, still ad hoc, so the container owner record (D-097) is unchanged. `ops/release/identity-baseline.txt` was changed on purpose; the upgrade test is recorded in `docs/ops/upgrade-safety.md`.
- **Limits:** 0.1.3 and older have no updater, so 0.1.4 is installed by hand once. The feed is as live as `main`: a release is found only after `appcast.xml` is pushed. Not notarized, so a replaced app is still ad hoc; the signature that matters to the updater is the EdDSA one. Chat stays post-hackathon (D-100).
- **Confirmed:** 0.1.4 updated itself to 0.1.5 through the live feed on both of the CTO's Macs (reported 2026-12-20). The update key, what happens if it is lost, and how to back it up are in `docs/ops/update-signing.md`.
- **Gate:** because every release now reaches every tester without anyone choosing it, `ops/release/publish-mac.sh` is the way to publish. It refuses unless a passing upgrade-test record exists for the exact disk image (`ops/release/record-upgrade-test.sh`, `check-record.sh`), the identity check passes, `main` is clean and equal to `origin/main`, and the release and feed entry do not exist yet. A person still has to attest the Touch ID send (`--touch-id-sent`). The gate is tested by `ops/release/test-release-gates.sh`.
- **Key rotation:** Sparkle documents rotation only for apps signed with an Apple Developer ID. Hiy is ad hoc signed, so a lost or stolen key means a manual download for every tester once. Revisit with D-097 if an Apple Developer Program membership is bought.

## D-103: One domain for the landing page, the web app and the invites (web L1)

- **Date:** 2026-12-20
- **Decision:** CTO. `hiy-passkey.vercel.app`: the landing page at `/`, the web app at `/app`, invites at `/h/{hiyveId}` and `/@{tag}`. A passkey is bound to the domain, not the path, so one domain keeps one wallet reachable from all of them. Deploys go only to the existing Vercel project `hiy-passkey`; no new projects or domains. `/.well-known/*` keeps working unchanged. Plan: `docs/web/plan.md`.

## D-104: The landing page leads with dollars and stays honest (web L2)

- **Date:** 2026-12-20
- **Decision:** CTO. Headline: "Your money in dollars, moving between your people." Supporting story: "Hiy me $20", hiyves, voice notes, the Hiylife. It says testnet and test-mode ramps. No testimonials, user counts or logos that do not exist.

## D-105: The web wallet is a WebAuthn passkey (web L3)

- **Date:** 2026-12-20
- **Decision:** CTO. ES256, relying party `hiy-passkey.vercel.app`, discoverable, user verification required. The address is derived on the device and must equal `docs/vectors`. The browser stores only the public descriptor `{credentialId, publicKey, cAddress}` in IndexedDB; no key material exists to leave the device. Builds on D-066.

## D-106: Recovery on a new browser goes through the relay by credential id (web L4)

- **Date:** 2026-12-20
- **Decision:** CTO. The relay already stores `credentialId` and `publicKey` when a wallet is deployed, so there is no separate registration; the new piece is `GET /v1/accounts/by-credential/:credentialId` (public data, per-IP limited). On a browser that has the passkey but no descriptor, one assertion gives the credential id, the relay returns the public key, and the client re-derives the address from it and rejects a mismatch. A second wallet is never created automatically.

## D-107: The web has the same features as the Mac app (web L5)

- **Date:** 2026-12-20
- **Decision:** CTO. Balance always visible, tags, faces, hiys, asks, text and voice notes, hiyves, bills, shares, the honeycomb, claims (phone sends show the honest "not available yet" state while SMS is off), Add money and Cash out in test mode, and Receive from outside Hiy. Cross-platform behaviour is UNVERIFIED until the real-browser script (`docs/web/chrome-test.md`) has run.

## D-108: Voice notes work across platforms (web L6)

- **Date:** 2026-12-20
- **Decision:** CTO. Record with `MediaRecorder`, preferring `audio/mp4`. A browser that can only record WebM/Opus is converted to m4a by the relay on upload so the Mac can play it. Same limits as the Mac: 60 seconds and 1 MB. Converting needs ffmpeg in the relay image; that is its own relay change, tested and deployed in Part D.

## D-109: Live updates use the Mac's mechanism; web push is a bonus (web L7)

- **Date:** 2026-12-20
- **Decision:** CTO. The web polls the relay as the Mac does. Web push only for an iPhone Home Screen install and Android, behind permission, and marked UNVERIFIED until tried on real devices.

## D-110: The web app is an installable PWA with an honest offline shell (web L8)

- **Date:** 2026-12-20
- **Decision:** CTO. Manifest, icons, standalone display, a hand-written service worker. Offline it shows the last known balance marked stale with the time it was read, never a fake `$0.00`.

## D-111: Web security (web L9)

- **Date:** 2026-12-20
- **Decision:** CTO. Strict CSP, no third-party scripts or trackers, no secrets in the bundle, the relay's CORS locked to this origin (the relay had none; it is added), and every money action goes through the web invocation guard and a passkey prompt (D-022, no blind signing).

## D-112: Web copy and lints (web L10)

- **Date:** 2026-12-20
- **Decision:** CTO. Text comes only from `shared/copy/en.json` (landing and web keys are added there first), the glossary applies, and the copy, glossary, key and spray lints are extended to `web/` and `shared/core/`. Tests run in Node only (the relay's runner); no Playwright and no browser downloads. Real-browser results come from the founder's Chrome through `docs/web/chrome-test.md` and stay UNVERIFIED until reported.


## D-113: Next.js, as a static export, replaces Vite for the web (amends D-103 stack, plan section 2)

- **Date:** 2026-12-20
- **Decision:** CTO. The web is Next.js (App Router, `output: "export"`) with React and TypeScript, not Vite. The site stays fully static: nothing renders on a server, because passkeys, signing and the no-blind-signing guard run in the browser. Routes: `/` (landing), `/app` (the web app), `/invite` (served for `/@{tag}` and `/h/{id}` by `vercel.json` rewrites). The landing page was restyled at the same time (phone mock, feature grid, honeycomb panel, questions).
- **Consequences:** Next puts small inline scripts in each page, so the deploy lists each by SHA-256 in the content security policy (`ops/web/csp.mjs`); `script-src` never allows `unsafe-inline` or `unsafe-eval`. Web builds are pinned to Node 24 (`.nvmrc`, `engines`), which Vercel also supports; `ops/web/deploy.sh` runs the build under it with `fnm` and uploads the finished site, because Vercel's own build only sees the uploaded folder.
- **Process (same day):** a git pre-push hook (`.githooks/pre-push`, installed with `ops/dev/install-hooks.sh`) runs `ops/dev/check.sh`: the lints, the relay, `shared/core` and web tests, the type checks, and a test that every shell script runs under bash with `set -euo pipefail`. Test and lint output is never piped through `tail` or `head`, because that hides the exit code.

## D-114: The relay answers browsers, and finds a wallet by passkey id (Part C)

- **Date:** 2026-12-20
- **Decision:** CTO. The relay allows cross-origin calls from exactly `https://hiy-passkey.vercel.app` (`WEB_ORIGINS`, exact match, no wildcard) and adds `GET /v1/accounts/by-credential/{credentialId}` so a person on a new browser can get back to their Hiy with their passkey. The lookup returns only the public descriptor (address, credential id, public key), is limited per client, and a miss is a plain 404.
- **Consequences:** Path parameters may now be up to 400 characters, because a credential id can be 64 bytes. The Mac app is unaffected (no Origin header, no CORS headers).

## D-115: How the web app starts, saves and reads (Part C)

- **Date:** 2026-12-20
- **Decision:** CTO (defaults taken; see QUESTIONS in the report).
  - **Two buttons, not an automatic check.** A browser cannot ask "is there a Hiy passkey here" without showing a prompt, so the welcome screen offers "Get Hiy" and "I already have a Hiy" and never creates or searches on its own. Recovery shows the browser's passkey list, asks the relay which wallet the chosen passkey belongs to (D-106), then **re-derives the address on the device and verifies the passkey's signature over a fresh challenge** before believing the relay.
  - **Save before send.** The descriptor is saved to IndexedDB (marked not deployed) before anything is sent to the relay, so a failed, closed or offline page never orphans a passkey; the next visit finishes the deploy with the same idempotency key. What the browser stored is checked against its own key on every start.
  - **The passkey's domain is the page's own host** (`hiy-passkey.vercel.app` live, `localhost` in development), so a preview URL cannot silently make a passkey for the live domain.
  - **Balance through the relay.** The page may talk only to the relay (CSP), so the relay gained `GET /v1/accounts/{address}/balance` (public, read only, remembered 5 seconds). The page keeps the last balance it read and shows it as stale with the time when the relay cannot be reached; it never shows `$0.00` for "could not ask".
  - **The service worker** keeps only this site's own pages and fingerprinted scripts; it never touches a request to another site (the relay), a POST, or the landing and invite pages.
  - **`/selfcheck`** runs the shared vectors inside the page so the founder's Chrome can show N/N (A.4).
  - **`/health`** is ready only when the database and the chain answer (503 `starting` otherwise).
- **Consequences:** the name asked in onboarding is kept only on the device (as on the Mac). A person who taps "Get Hiy" while already owning a Hiy makes a second wallet; the screen cannot know. `docs/web/chrome-test.md` section C is where a real browser confirms all of this; until then it is UNVERIFIED.

## D-116: The web follows the landing page's look; the Mac keeps its own tokens for now (Parts C to G)

- **Date:** 2026-12-20
- **Decision:** CTO. The web app uses the landing page's design system (black, `#111113` cards, `#1C1C1E` fills, gold `#C9A54A` on `#2E2714`, honey `#F5B833`, system font, pill buttons, no gradients). Those values live in `shared/tokens/brand.json`, emitted as `--brand-*` CSS variables next to the Mac's `colors.json` variables. Where they differ the landing wins on brand; the Mac's components stay the reference for layout and behaviour: on a phone the web is the menu bar popover (one column), on a wide screen the expanded window (faces left, thread right). Component names follow `docs/design/components.md`.
- **Why a new file, not `colors.json`:** the Mac's `colors.json` must stay byte-equal to the design canvas (`ThemeTests`). The Mac does not read `brand.json` yet; moving the Mac's gold and honey into tokens is a separate Swift change (QUESTION).
- **Consequences:** `shared/core` gained `brandCssRoot`; a test fails if the landing's palette and `brand.json` drift apart. `/design?screen=...` shows the home with sample data for Mac-versus-web comparison (`docs/design/screens/web/compare/`).

## D-117: How the web signs in for asks, voice notes and hiyves, and what it cannot do yet (Part D)

- **Date:** 2026-12-20
- **Decision:** CTO (defaults taken).
  - **One passkey signature opens a day** (`session.open`, D-077). The token is kept in memory only; a reload or a killed home-screen app asks once more. Reading hiys and the balance needs no session, so the app opens without a prompt. A "Turn on asks and voice notes" card asks for it from a tap (Safari refuses a passkey prompt without one).
  - **Money keeps the Mac's order:** the relay prepares, the guard (`shared/core`) checks the entry is exactly the hiy approved, only then the passkey is asked, the signature is checked locally, then it is submitted. Retrying the same sheet reuses its idempotency key.
  - **The relay now allows the `Authorization` header and `DELETE`** in CORS for the web origin (still exact-origin, no credentials, no wildcard).
  - **Voice notes: only where the browser records `audio/mp4`** (Safari on iPhone and Mac). Chrome and Firefox record webm; the relay takes only m4a, and no converter was added (no ffmpeg on the relay). Those browsers can play notes, not record them, and say so. A voice note that cannot be sent stops the hiy; it is never sent without the note the person attached.
  - **No free-standing text notes.** The relay has no chat route (encrypted chat is after the hackathon, D-100); a "text note" is the note on a hiy or ask.
  - **Live updates by polling** every 8 s while the page shows, and at once on return or reconnect. Money amounts show two decimals as on the Mac.
- **Consequences:** web push is a bonus in Part G.


## D-118: Money screens on the web, in test mode (Part F)

- **Date:** 2026-12-20
- **Decision:** CTO (defaults taken).
  - **No ramp layer exists in the relay** (no `/v1/ramps` routes), and the Mac's Cash out is a labelled mock. The web does the same: Cash out is a screen that says "Test mode" and "No bank is connected and no real money moves." Add money opens Receive, exactly as the Mac's Add money button does (it gives test money from the faucet and shows the address). When a ramp sandbox is merged, both apps change together.
  - **Receive** shows, in this order: the warning "Test network only. Don't send real money here. It can't be recovered." (`receive.outside.warning`), the address, a QR code of the address, Copy, and "Get test money" (the relay's `POST /v1/faucet`, once per wallet, a refusal reads "Test money isn't available right now.").
  - **The QR code is made on the page** (`src/wallet/qr.ts`, byte mode, level M, versions 1 to 6; about 250 lines, no library, no network). It was read back by macOS's own QR reader for text of every size it supports, and its tests keep a digest of those codes.
  - **The "Test mode" badge** is on the balance card of the web home and now on the Mac's main balance card (full and compact) too; the Mac's Receive screen now shows the same warning above the address. Same copy keys on both.
- **Consequences:** the Mac needs a rebuild and a release to carry the warning and badge; nothing else about releases changes.

## D-119: One content security policy per route; web push is not built (Part G)

- **Date:** 2026-12-20
- **Decision:** CTO (defaults taken).
  - **Two policies, never both on one path.** `/` (the landing page) keeps the looser one: `script-src 'self' 'wasm-unsafe-eval'` (the 3D models' decoder) and `blob:` for images and connections. Every other path (`/app`, the invite pages `/h/:id` and `/@tag`, `/design`, `/selfcheck`) gets the strict one: `script-src 'self'` plus the hashes of Next's own inline scripts, no `wasm-unsafe-eval`, no `blob:` anywhere in scripts, images from the site and `data:` only, connections to the site and the relay only. `media-src` allows `blob:` so a voice note plays from the page's memory. In `vercel.json` the strict rule is `/:path+` and the loose one is `/`, so no path matches both; the other security headers stay on `/(.*)`. `ops/web/csp.mjs` adds the hashes to both.
  - **Web push is not built.** It needs a relay route to keep subscriptions, a signing key (a secret), a send path on each hiy or ask, and a real iPhone (iOS 16.4+, installed to the Home Screen) and an Android to test on. None of it can be checked here, and an unchecked push path is worse than none. The apps check every 8 seconds while open. It stays UNVERIFIED and unbuilt; the documents say so.
  - **PWA colours are the brand's black** (`#000000`) for the splash and the status area, matching the landing page and the web home. The offline shell was already built in Part C: the app page and its scripts are kept, the balance is the last one read and marked "Last known balance", and an unreadable balance says "Balance unavailable", never `$0.00`.
- **Consequences:** README and PLATFORMS.md carry the web links and the real-versus-mocked table. `docs/web/device-test.md` lists the steps to run on a real iPhone and Android.

## D-120: Profile pictures: shared by choice, seen by the people you have dealt with

- **Context:** The Mac drew its own account picture on its own screen only; nobody else saw it.
- **Decision:** CTO (answered in chat).
  - **Off by default, a choice in Settings** ("Share my picture"). The picture is the Mac account picture, cropped to a square and shrunk to at most 256 by 256, as a JPEG of at most 64 KB. Turning it on sends it (one Touch ID if the day's session is closed) and stays off when that fails. Turning it off deletes it on the relay; if the delete fails the switch stays on, so the setting matches the relay.
  - **Seen only by people who have dealt with this wallet:** a hiy (pending or succeeded), an ask, or a hiyve in common. Anyone else gets the same `404` as for no picture. The relay itself can read the pictures it stores (test network only).
  - **Reading** is a background read: the Mac and the web look at the people on screen once every ten minutes and keep what they show when a look fails. Nobody's picture is fetched twice inside that window.
  - **Not built:** a later change of the Mac account picture is not noticed; switch sharing off and on to send the new one. The web shows pictures (D-121 adds sending one).
- **Consequences:** relay schema version 10 (`avatars`), three routes in `docs/relay-v1.md`. CORS is unchanged here; D-121 adds `PUT` for the web. The relay must be deployed before the Mac or web can use it.

## D-121: Web profile pictures; hiyve and person avatars are all circles

- **Context:** The web showed other people's pictures (D-120) but could not send its own, and a hiyve's initial sat in a rounded square while a person's sat in a circle.
- **Decision:** CTO (answered in chat).
  - **Web upload:** the menu has "Your picture". The person chooses an image file (any type the browser reads, at most 20 MB). The browser crops the middle square, shrinks it to at most 256 by 256 (never enlarged) and saves a JPEG of at most 64 KB, trying qualities 0.85, 0.7, 0.55, 0.4; the relay enforces the same limits again. It is sent with `PUT /v1/avatar` and shown at once. "Remove picture" calls `DELETE /v1/avatar`. Choosing a picture is the act of sharing: there is no separate switch on the web. A failed change keeps what was there and shows one sentence.
  - **Same rules as D-120:** only the people with a hiy, ask or hiyve in common see it; the relay can read it; testnet only.
  - **Relay CORS now allows `PUT`**, for this one route; the allow-list of origins is unchanged.
  - **Avatars are circles everywhere on the web:** a hiyve with no picture shows its first letter in a circle, like a person. (The landing page's animated phone mock-up still draws a hiyve as a rounded square; it is a picture of the old design, left as it is.)
- **Consequences:** Needs the relay deployed before the web (the browser's preflight for `PUT` fails otherwise). `docs/relay-v1.md` notes the method. The picture is made in the browser from `createImageBitmap` and a canvas, which the unit tests cannot run: only the maths (crop, quality ladder, limits) is tested in Node.

## D-122: Two networks, fully separate; the toggle is for internal builds only (N1 to N5)

- **Date:** 2026-12-21
- **Context:** The founder wants to use Hiy with real money, in small amounts, alone. Public builds and the public web app stay testnet-only. Hackathon demos stay on testnet with mocked ramps.
- **Decision:** CTO.
  - **N1 Two networks, nothing shared.** Testnet and mainnet each have their own relay service on Railway (the mainnet one is "relay-mainnet" with its own volume, database and secrets), their own contract deployments, and their own descriptors, faces, tags, history and caches in the apps. No data and no keys are shared between the relays.
  - **N2 The toggle is internal.** Settings > Developer > Network exists only in internal builds. Public GitHub releases and the public web app are compiled testnet-only, and a build check proves that the mainnet option and the mainnet relay URL are absent from them.
  - **N3 Switching needs Touch ID and a confirmation screen** that names the network being entered. The default is testnet.
  - **N4 Mainnet is unmistakable.** An amber "Real money" banner on every screen on mainnet; testnet keeps the "Test mode" badge. Copy lives in `shared/copy`.
  - **N5 Same wallet key, a different address per network** (the network is part of address derivation and of signatures). One descriptor per network. A hiy cannot cross networks: invite links and tags carry their network, and a mismatch is refused with a clear message.
- **Consequences:** Built in Parts D and E. Nothing here changes the testnet relay or the public builds.

## D-123: Mainnet limits, no escrow, funding through a G account (N6 to N8)

- **Date:** 2026-12-21
- **Decision:** CTO.
  - **N6 Limits while internal:** $5 per hiy, ask payment, share or ramp order, and $20 per day in total, enforced in the app and in the mainnet relay. Only the founder's wallets may use the mainnet relay (an allowlist).
  - **N7 On mainnet** there is no claim escrow (it is unaudited), so sending to a phone number is off. There is no faucet. Ramps go only through Linq.
  - **N8 Funding:** exchanges usually cannot send to a C address, so mainnet funding arrives at a G account (the ramp inbox, or the founder's own Stellar wallet such as Lobstr) and is forwarded to the Hiy wallet. "Receive from outside Hiy" on mainnet explains this and shows the G funding address, not the C address.

## D-124: The Linq adapter (K1, K4, K6)

- **Date:** 2026-12-21
- **Context:** Linq pays naira to Nigerian banks for USDC on Stellar (off-ramp) and delivers USDC for naira (on-ramp). Its API is mainnet only: there is no sandbox and every order moves real money. The reference used is `https://switch.uselinq.xyz/llms-full.txt` (fetched 2026-12-21).
- **Decision:** CTO, with the details below taken from that reference.
  - **K1 Linq runs only on the mainnet relay**, inside the D-123 limits and allowlist. On testnet the ramps stay mocked and labelled "Test mode" (D-069).
  - **K4 Webhooks:** the signature is `X-Linq-Signature: sha256=<hex>`, an HMAC-SHA256 of the raw body with the webhook secret, compared in constant time. Linq sends each event once, so a reconcile job polls `GET /b2b/status` and `GET /b2b/onramp/status` for every order that is not final.
  - **K6 Orders:** every order gets a fresh `idempotencyKey`, reused only when that same order is retried. `refundAddress` is always sent (the ramp inbox). `POST /b2b/verifybank` runs before every off-ramp. The 10-minute deposit window and the limit of 10 orders a minute per key are respected; a 429 is retried with a growing wait.
  - **Our choices** (not in the brief): off-ramp orders send `manualDeposit: true`, so a short deposit pays out less rather than costing us the shortfall (Linq pays the full locked amount otherwise). The adapter checks that the order's `chain` is `stellar`, that `coinType` is the USDC of the Circle issuer, and that `walletAddress` is a G address before anything is sent to it. A status it does not know is kept as the order's raw text and never moves the order. The on-ramp create call has no documented idempotency key, so it is retried only after a 429 (the request was refused), never after a timeout or a 5xx.
- **Consequences:** `relay/src/server/ramp/`. Money amounts are integers of 1/10,000,000 inside Hiy; Linq's JSON numbers are converted at the edge from their printed decimal form, never through float arithmetic.

## D-125: The ramp inbox (K2), a temporary custody exception

- **Date:** 2026-12-21
- **Decision:** CTO.
  - Linq accepts only classic G addresses for on-ramp delivery and for refunds, and only G addresses pass its trustline check. So a G account controlled by relay-mainnet, with a USDC trustline, **receives** on-ramp USDC and refunds, and forwards them to the user's C wallet by a SAC transfer in the same job.
  - **Off-ramp:** the user's C wallet sends to the inbox (a SAC transfer the user signs with Touch ID), and the inbox sends a classic payment to the Linq deposit address.
  - **Every hop is logged** with its transaction hash. Any balance left in the inbox for more than 15 minutes raises an alert.
  - **Built (Part B, tested on testnet with a mock partner):** orders and hops are in `ramp_orders` and `ramp_hops` (relay schema v11). A hop that may have been sent is never sent again by itself: its claim stays at "sending", the order is flagged and an alert goes out. An off-ramp deposit is paid to Linq only inside the 10-minute window (with 30 seconds to spare); a deposit that comes later, or an order Linq times out, is sent back from the inbox to the wallet. The 15-minute alert counts from the first time the inbox held any USDC without being empty since.
  - **This is custody by the relay for a few minutes**, which Hiy otherwise does not do. It is recorded here as an exception to be removed if Linq confirms C-address support and detection of Soroban token transfers.

## D-126: Secrets and personal data for the ramps (K3, K5)

- **Date:** 2026-12-21
- **Decision:** CTO.
  - **K3** `LINQ_API_KEY`, `LINQ_WEBHOOK_SECRET`, the inbox secret key and every mainnet relay key live only in Railway or a local gitignored `.env`. They are never printed, logged or committed. The founder sets them; the repo lists variable names only.
  - **K5** The NIN is passed to Linq for KYC and is never stored by Hiy: only the KYC status is. Bank details are stored as a masked label only. The customer email must be the user's real email (Linq requires it) and is stored only for the `customerRef` mapping.


## D-127: Mainnet contract deployment is gated and reproducible

- **Date:** 2026-12-21
- **Decision:** CTO (Part C of the Linq and mainnet brief).
  - The WebAuthn verifier and the account factory go to mainnet from the exact wasm already on testnet: `scripts/deploy-contracts-mainnet.ts` reads the hash-named copies in `contracts/deployments/wasm/` and refuses unless every hash equals the one in `testnet.json`. The account wasm is uploaded only. The claim escrow is not deployed (D-123); `readDeployments(path, "mainnet")` rejects a mainnet record that has one.
  - The script is a dry run unless given `--confirm-mainnet`. It also refuses to run twice (`mainnet.json` exists) and refuses when the deployer holds under 96 XLM. It is only run after the founder has funded the deployer and said go.
  - The mainnet accounts (deployer, relay source, ramp inbox) are created by `scripts/mainnet-keys.ts` into `relay/.env.mainnet` (gitignored, mode 600). Only public addresses are printed.
  - The mainnet USDC issuer in `relay/src/stellar.ts` was checked against Circle's published list (`GA5ZSEJY…4KZVN`).
  - `npm run budget:mainnet` itemises the XLM needed (read-only simulation against a mainnet RPC; figures carry a 25% margin, and the instance and wallet-deploy costs are measured on testnet, so they are estimates).

## D-128: The CTO may waive the person-run upgrade checks, in the open

- **Date:** 2026-12-21
- **Decision:** CTO. For release 0.1.6 the CTO instructed in chat to publish without running the upgrade test.
  - `ops/release/waive-upgrade-test.sh` writes the record with `container_files`, `owner_record`, `wallet_status` and `touch_id_sent` set to `waived`, plus `waived_by` and `waived_reason`. `check-record.sh` accepts `waived` only when both are present and prints a warning. The identity check and the signature check can never be waived.
  - The record is committed with the release, so the waiver is visible in the history. The default stays the full test; a waiver is for the CTO to use on purpose.
