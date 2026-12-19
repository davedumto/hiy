# Hiy: Technical Specification

Status: Research-verified draft, 18 December 2026
Companion document: Hiy Product Vision and User Journey

## Verification legend

- **[CONFIRMED]** checked against a primary or near-primary source during research (18 Dec 2026)
- **[PARTIAL]** partly confirmed; the remaining detail must be checked before build
- **[OPEN]** not confirmed; blocks a build step until resolved
- **[DECISION]** a product or architecture choice for you

---

## 0. Stack (as decided)

| Layer | Technology |
|---|---|
| Client UI | Swift 6, SwiftUI, AppKit for the macOS menu bar |
| Relay backend | Node.js with TypeScript, `@stellar/stellar-sdk` |
| Smart contracts | Rust, compiled to Soroban WASM (`soroban-sdk`) |
| Smart account | OpenZeppelin Stellar Contracts (smart account and WebAuthn verifier) |
| Fee sponsorship | Implemented in code phase (see section 4.4) |
| Partners | Linq (NGN) and Koywe (LatAm) through the relay |

Soroban contracts must be written in Rust. The relay can be JavaScript, but it cannot write contracts.

---

## 1. Architecture and trust boundaries

```mermaid
flowchart LR
  subgraph Client["Apple client (Swift)"]
    UI["Menu bar / UI"]
    ID["Identity and passkeys"]
    ST["Stellar engine"]
  end
  subgraph Relay["Minimal-state relay (Node.js + TypeScript)"]
    AA["App Attest checks and rate limits"]
    FS["Fee sponsorship (code phase)"]
    LQ["Linq adapter"]
    KW["Koywe adapter"]
    DL["Deferred links and OG host"]
  end
  CK[("CloudKit private and shared zones")]
  subgraph Chain["Stellar (Soroban)"]
    SA["Smart account C..."]
    USDC["USDC SAC"]
    ESC["Claimable escrow"]
  end
  LINQ["Linq (NGN)"]
  KOY["Koywe (LatAm)"]

  UI --> ID
  UI --> ST
  ID --> CK
  ST --> SA
  ST --> USDC
  ST -->|sponsor requests| AA
  AA --> FS
  FS -->|fee-bump submission| Chain
  LQ --> LINQ
  KW --> KOY
  ST -->|quotes and orders| LQ
  ST -->|quotes and orders| KW
  DL -->|claim records| ESC
```


Three layers. Hiy never holds user funds, private keys, or private conversations.

```
┌──────────────────────────────────────────────────────────────────────┐
│                 Apple client (macOS 14+, iOS 17+, iPadOS 17+)        │
│  Menu bar / UI · Apple identity and passkeys · Stellar engine        │
│  (Soneso SDK for RPC and XDR; direct Soroban invocation)             │
└───────────┬───────────────────────┬───────────────────────┬──────────┘
            │                       ▼                       ▼
            │              ┌──────────────────┐   ┌──────────────────────┐
            │              │ CloudKit          │   │ Stellar network      │
            │              │ private + shared  │   │ USDC (Circle SAC)    │
            │              │ zones             │   │ Smart account (C…)   │
            │              └──────────────────┘   │ Claimable escrow     │
            ▼                                       │ (Soroban, Rust)      │
┌──────────────────────────────────────────────────┴──────────────────────┐
│           Minimal-state non-custodial relay (Node.js + TypeScript)       │
│  App Attest checks · rate limits · fee sponsorship          │
│  Linq adapter · Koywe adapter · deferred-link and OG preview host        │
│  * Never holds user keys, fiat, or stablecoin balances *                 │
└──────────────────────────────────────────────────────────────────────────┘
```

The relay stores partner order records, idempotency keys, rate-limit counters, App Attest key registrations, and (if decision D2 selects option A) encrypted claim records. It does not store private keys, fiat or stablecoin balances, or raw national IDs.

---

## 2. Apple client

### 2.1 Targets

- **macOS 14+.** One `NSStatusItem` per pinned face, not `MenuBarExtra`, which only supports a single static icon.
- **iOS 17+ and iPadOS 17+.** SwiftUI app. iMessage invites use `MFMessageComposeViewController`. Other share targets use `UIActivityViewController`.
- **Optional:** iOS 26 and macOS 26 features behind availability checks.

### 2.2 Stellar SDK

**[PARTIAL]** Soneso `stellar-ios-mac-sdk` is at 3.4.7 (Swift Package Manager `from: "3.4.7"`). Its published platform minimums are iOS 13 and macOS 10.15; our targets are higher. It supports Horizon, Soroban RPC, and invoking contracts, and it covers 17 SEPs.

The SDK **does not yet support passkey smart wallets** officially. Its maintainers say they are working on it, and they offer an experimental `SwiftPasskeyKit`. Decision D7 below covers this.

Unverified: the builder names in v2 (`OZSmartAccountBuilders`, `SmartAccountUtils.deriveContractAddress`). `OZSmartAccountBuilders` exists in the SDK documentation as a signer-builder utility. The derivation helper is not confirmed.

### 2.3 Apple dependencies

- **CloudKit container:** `iCloud.app.hiy.shared` [rename from v2 domain; confirm availability]
- **Associated Domains:** `webcredentials:hiy.app` and `applinks:hiy.app`
- **App Attest:** `com.apple.developer.devicecheck.appattest-environment`
- **Group Activities:** `com.apple.developer.group-session`
- **Local network:** `NSLocalNetworkUsageDescription`, and `NSBonjourServices` containing `_hiy-nearby._tcp`
- **Microphone and speech:** `NSMicrophoneUsageDescription`, `NSSpeechRecognitionUsageDescription`
- **Face ID usage description:** only if `LocalAuthentication` is used directly. Not needed for AuthenticationServices passkeys.

---

## 3. Identity and passkey wallet

### 3.1 Identity and contact discovery [CONFIRMED]

- `CKContainer.default().fetchUserRecordID()` gives an app-scoped identifier with no sign-in screen. No login flow, no email box, no password.
- **Name and profile photo:** CloudKit surfaces the user's name and avatar from their Apple ID with no additional sign-in. Hoy (gethoy.app) confirms this works on iPhone and iPad using the same CloudKit-only approach. The exact API (likely `CKDiscoverAllUserIdentitiesOperation` returning `CKUserIdentity` with `nameComponents`, plus a CloudKit asset for the photo) must be pinned during the Swift build phase. [PARTIAL — confirm exact call against Hoy's behaviour]
- Friend discovery needs the user to grant discoverability (`CKContainer.requestApplicationPermission` with `userDiscoverability`). Apple performs the matching from the user's Contacts, using `CKDiscoverAllUserIdentitiesOperation` or `discoverUserIdentity(withPhoneNumber:)`. Hiy never accesses Contacts directly.
- Profile data (name, avatar, wallet address) lives in the private database and is shared to channel participants through the shared zone only. Nothing wallet-related goes to the public database.

### 3.2 Passkey and smart account

```mermaid
sequenceDiagram
  actor U as User
  participant A as Hiy app (Swift)
  participant AP as Apple AuthenticationServices
  participant R as Relay
  participant C as Stellar (Soroban)

  U->>A: Tap "Create wallet"
  A->>AP: createCredentialRegistrationRequest (rp: hiy.app, userID = CloudKit record)
  AP->>U: Face ID or Touch ID
  U-->>AP: Confirm
  AP-->>A: Credential ID and P-256 public key (65 bytes)
  A->>A: Derive C... address from credential ID and salt
  Note over A,C: Nothing deployed yet. The address can already receive USDC.
  A->>R: First outbound action (sponsored)
  R->>C: Deploy smart account (sponsored)
  C-->>R: Deployed
  R-->>A: Wallet ready
```


**Protocol support [CONFIRMED].** Stellar Protocol 21, live on mainnet since June 2024, added native secp256r1 verification (CAP-0051). Passkeys can sign Soroban authorizations directly. The Stellar developer docs state this.

**Smart account [PARTIAL].** The recommended framework is OpenZeppelin Stellar Contracts (Rust), which includes a WebAuthn verifier and smart account with context rules and signers. Two TypeScript SDKs wrap it (Smart Account Kit, recommended for new projects; and the legacy Passkey Kit). Neither is native Swift, so our Swift client calls the contracts directly, or uses `SwiftPasskeyKit` after evaluation (D7).

**Registration flow:**
1. Create `ASAuthorizationPlatformPublicKeyCredentialProvider` with relying party `hiy.app`.
2. Request registration with the CloudKit record ID as `userID`.
3. Face ID or Touch ID once. The passkey syncs through iCloud Keychain.
4. Extract the 65-byte uncompressed P-256 key and the credential ID.
5. Derive the smart account `C…` address deterministically from the credential ID and salt [PARTIAL: confirm the derivation the OZ factory uses].
6. Deploy lazily on the first outbound transaction or claim, sponsored by the relay. Until then, the derived `C…` address can already receive USDC through the Stellar Asset Contract (SAC).

### 3.3 Classic `G…` rails and the inbox key [PARTIAL]

Stellar classic `G…` accounts use Ed25519, so passkeys cannot sign for them directly.

**Evidence from research:** a public repository (`Rinku-Labs/linq-stellar`) describes Linq-style Stellar settlement where the payer sends USDC to a single-use Stellar account, Linq disburses NGN, and the USDC is swept to treasury, with sponsored reserves returned on merge. This suggests Linq's Stellar deposit addresses are classic accounts. It is a third-party repository, not Linq's documentation. Confirm with Linq [OPEN].

**Design:**
- If a partner requires `G…`, the inbox keypair is an Ed25519 key the app creates, stored in iCloud Keychain.
- **Storage [CORRECTED]:** `kSecAttrSynchronizable` cannot be combined with hardware-only accessibility, so the inbox key uses `kSecAttrAccessibleWhenUnlocked`. It syncs with the passkey. [DECISION D4]
- **Outbound to `G…`:** one passkey-signed flow moves USDC from `C…` to the inbox `G…` and then to the partner deposit address, with fees sponsored.

### 3.4 Recovery

- **Primary:** the synced passkey.
- **Second signer, option A:** a passkey on another device the user owns (for example an iPad).
- **Second signer, option B:** a recovery key shown once at setup.
- **Policy:** adding or removing signers requires an existing signer.

The "Apple contact guardian" idea from v1 is removed; no such platform mechanism exists. [DECISION D3]

---

## 4. Money: contracts and transactions

### 4.1 USDC transfer

```mermaid
sequenceDiagram
  actor S as Sender
  participant A as Hiy app
  participant AP as Passkey (Face ID)
  participant R as Relay
  participant RPC as Soroban RPC
  participant C as Stellar ledger
  participant CK as CloudKit (shared zone)
  participant B as Receiver app

  S->>A: Drag $50 onto a face
  A->>A: Pre-flight checks (balance, canonical USDC, anomaly)
  A->>RPC: simulateTransaction (SAC transfer, 7 decimals)
  RPC-->>A: Auth entries and footprint
  A->>AP: Sign authorization payload hash
  AP-->>S: Face ID prompt
  S-->>AP: Confirm
  AP-->>A: Assertion
  A->>R: POST /v1/tx/sponsor (assertion, App Attest, idempotency key)
  R->>R: Validate contract, function, limits, quota
  R->>C: Submit sponsored transaction
  C-->>R: Success (poll getTransaction)
  R-->>A: Transaction hash
  A->>CK: Write ChannelEvent(payment, txHash)
  CK-->>B: Silent push
  B->>C: Verify hash, from, to, amount, asset
  B-->>B: Show "Paid"
```


- Circle's USDC on Stellar is a Stellar Asset Contract. Mainnet issuer: `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`. Stellar USDC uses **7 decimals**.
- Example: $50 is `500000000` in the SAC `transfer` call.
- Stellar Developer docs list USDC on Stellar as native issuance, not a wrapped asset, and Circle's CCTP moves USDC between Stellar and other chains [CONFIRMED].

### 4.2 Client verification of payments

The receiving client verifies the payment on Horizon or Soroban RPC and does not trust CloudKit:

1. The transaction succeeded.
2. The invoked contract is the canonical USDC SAC.
3. The transfer's **from, to, and amount** match the expected values, read from the contract events or the invocation arguments.
4. The asset is the canonical issuer. Reject any other asset named USDC.

### 4.3 Claimable escrow (Soroban, Rust)

```mermaid
stateDiagram-v2
  [*] --> Created: create_drop (USDC locked)
  Created --> Claimed: claim(secret) before expiry
  Created --> Reclaimed: reclaim(sender) after expiry
  Claimed --> [*]
  Reclaimed --> [*]
```


One mechanism only: a small Soroban escrow contract.

- `create_drop(claim_key_hash, sender, amount, expires_at)` moves USDC into the contract.
- `claim(claim_secret, recipient)` pays out if the secret hashes to `claim_key_hash` and the drop has not expired.
- `reclaim(sender)` returns funds after expiry.

The contract must be audited before mainnet. Classic claimable balances are not used, because they require a classic trustline on the claimant's `G…` account.

### 4.4 Fee sponsorship

Fee sponsorship (paying network fees on the user's behalf) is implemented in the code phase and is out of scope for this document. The requirements it must meet are:

- Sponsor only allowed contracts (USDC SAC, the user's smart account, the escrow) and allowed functions (`transfer`, `deploy`, `claim`, `reclaim`).
- Enforce resource and fee limits from configuration.
- Require a valid App Attest assertion, a daily quota, and an unused idempotency key.

### 4.5 Deferred claim links [CORRECTED]

```mermaid
sequenceDiagram
  actor S as Sender
  participant A as Sender app
  participant R as Relay
  participant E as Escrow contract
  actor RC as Recipient (not on Hiy)
  participant SMS as Phone verification
  participant AS as App Store
  participant RA as Recipient app

  S->>A: Drop $50 to a non-user
  A->>E: create_drop(hash of claim secret)
  E-->>A: dropId
  A->>R: Store encrypted claim record (dropId, 14-day expiry)
  A-->>RC: iMessage link hiy.app/claim/dropId
  RC->>AS: Install Hiy
  AS-->>RA: First launch
  RA->>R: Deferred-link lookup (token)
  R->>SMS: Verify phone number
  SMS-->>R: Confirmed
  R-->>RA: Claim secret (bound to phone)
  RA->>E: claim(secret, recipient)
  E-->>RA: USDC paid to recipient smart account
```


Universal Links do not carry context across an App Store install [CONFIRMED]. The URL-fragment design in v2 would lose the claim secret for a new user, so it is replaced:

- **Option A (recommended for release one):** the relay stores the claim secret encrypted, with a 14-day expiry, and binds the claim to a phone number confirmed by one-time code. The relay can see the secret but cannot move funds.
- **Option B:** a third-party deferred-link provider. This removes relay custody of the secret but adds a vendor and a privacy dependency. Check its data handling.
- **Option C:** a bearer link with no binding. Simplest, but anyone who reads the message can claim.

[DECISION D2]

---

## 5. Partners

```mermaid
sequenceDiagram
  actor U as User
  participant A as Hiy app
  participant R as Relay
  participant P as Partner (Linq or Koywe)
  participant C as Stellar

  U->>A: Enter amount for cash-out
  A->>R: Request quote
  R->>P: Quote (Koywe: 10 to 15 second validity)
  P-->>R: Quote and expiry
  R-->>A: Locked payout
  U->>A: Confirm with Face ID
  A->>R: Create order (idempotency key)
  R->>P: Create order (deposit address)
  P-->>R: Order and deposit address
  A->>C: Send USDC to deposit address (sponsored)
  C-->>R: Transaction hash
  R->>P: Submit hash (Koywe) or wait for webhook (Linq)
  P-->>R: Webhook: paid and settled
  R-->>A: Silent push: Delivered to bank
```


### 5.1 Linq (Nigeria, NGN)

- **[PARTIAL]** Linq's consumer app is live on SUI, Solana, Base, BSC, and Aptos. A community-fund proposal lists Stellar as a planned USDC settlement path, and the public repository above describes it. Confirm whether Stellar settlement is live.
- **[OPEN]** No public Linq API documentation was found. (The "Linq.gg" result is an unrelated gaming payments company.) Obtain Linq's partner documentation, rate card, order window, and deposit-address type (`G…` or `C…`).
- **Backup Nigerian providers:** Daya API advertises locked rates with NGN payouts for USDC and USDT. Yellow Card also operates in Nigeria. Both are from vendor sources, not independently verified.

### 5.2 Koywe (LatAm)

- **[CONFIRMED]** Quotes are valid for 10 to 15 seconds, and a new quote is needed after expiry.
- **[CONFIRMED]** Authentication: `POST /api/v1/auth/sign-in` with API key and secret, returning a token.
- **[CONFIRMED]** Endpoints are scoped to organization and merchant IDs. Order types include `PAYIN`, `PAYOUT`, `BALANCE_TRANSFER`, and on-ramp. Crypto orders require a destination address.
- **[CONFIRMED]** Payment methods include PSE (Colombia), PIX (Brazil), SPEI (Mexico), and Khipu. Fiat currencies: BRL, COP, MXN, CLP, ARS, BOB, PEN, and USD (limited in Peru).
- **[OPEN, BLOCKER]** Koywe's published docs do not list Stellar as a supported network. Koywe may support USDC on other networks only. Ask Koywe directly before any LatAm build assumes Stellar.
- **Sandbox:** `api-sandbox.koywe.com`. Credentials are issued by contacting Koywe.

**Stellar-native LatAm fallbacks to evaluate [OPEN]:** Stellar's anchor standards (SEP-24 and SEP-31) for on and off ramps, and Bitso Business, which lists SPEI, PIX, PSE, and CVU rails with USDC liquidity. Neither's Stellar support has been confirmed.

---

## 6. Proximity and social

### 6.1 Invites

- iOS: `MFMessageComposeViewController`, with the invite URL in the body.
- macOS: `NSSharingService(named: .composeMessage)`, with `NSSharingServicePicker` for WhatsApp.
- Universal Links at `hiy.app`, with Open Graph tags for link scrapers.

### 6.2 Nearby drops (MultipeerConnectivity) [CORRECTED]

- **Service type:** `hiy-nearby` (10 characters). Rules: 1 to 15 characters, lowercase ASCII letters, digits, and hyphens, at least one letter, no leading or trailing hyphen [CONFIRMED].
- **Bonjour:** `NSBonjourServices` lists `_hiy-nearby._tcp` [CONFIRMED: Apple's guidance is underscore prefix plus `._tcp`]. The `_udp` entry from v2 is removed.
- Broadcast only rotated, ephemeral metadata. Exchange a signed `{stellarAddress, ephemeralNonce}` over the encrypted session, and require Face ID before settlement.

### 6.3 Group splits (SharePlay over AirDrop) [CONFIRMED with conditions]

- **[CONFIRMED]** Apple introduced SharePlay over AirDrop in iOS 17, where bringing devices together starts a SharePlay session.
- **[CONFIRMED]** The app must expose a `GroupActivity` (conforming to `Transferable`) to the share sheet or AirDrop flow, and must hold the `group-session` entitlement.
- **[PARTIAL]** The trigger still depends on the system share flow; we cannot start it silently.
- **Fallback:** MultipeerConnectivity join code. Required for the hackathon demo, and for any device pair where SharePlay does not start.

Sync split state with `GroupSessionMessenger`: `{splitID, participants, perPersonAmount, paidTxHashes}`.

---

## 7. On-device AI

- **[CONFIRMED]** Apple's Foundation Models framework shipped with iOS 26, iPadOS 26, and macOS 26.
- Gate: `#available(iOS 26, macOS 26, *)` uses the Foundation Models intent parser.
- Earlier OS versions use a deterministic parser, with `SFSpeechRecognizer` using on-device recognition only.
- The AI never signs. Output fills a confirmation sheet, and only Face ID executes.
- Receipts use Vision (`VNRecognizeTextRequest`), and FX always comes from a live relay quote.

---

## 8. Security controls

```mermaid
sequenceDiagram
  participant A as Hiy app
  participant AA as Apple App Attest
  participant R as Relay

  Note over A,AA: Once per install, per key
  A->>AA: generateKey (Secure Enclave)
  A->>R: Request challenge
  R-->>A: Challenge
  A->>AA: attestKey(keyId, hash of challenge)
  AA-->>A: Attestation object
  A->>R: Register attestation
  R->>R: Verify attestation, store key

  Note over A,R: Every sponsor request
  A->>AA: generateAssertion(keyId, hash of request)
  AA-->>A: Assertion
  A->>R: Request with assertion
  R->>R: Verify assertion and counter
```


- **App Attest [CORRECTED]:** `generateKey` creates a Secure Enclave key, `attestKey` is called once per key (about 5 seconds, so run it in the background), and `generateAssertion` runs on every sponsor request. Assertions fail on an unattested key. Handle `invalidKey` and `invalidInput` by regenerating the key and re-attesting.
- **Canonical USDC only:** one constant per network.
- **No blind signing:** the user sees destination, amount, token, and the local-currency equivalent before Face ID.
- **Idempotency:** a UUID stored before every partner call and sponsor request.
- **Sponsor abuse:** App Attest, per-user and per-IP limits, and a Soroban invocation allowlist.
- **Minimal data:** partner KYC stores only status values.

---

## 9. Test plan

- **Contracts (Rust):** passkey verification on testnet, escrow create, claim, reclaim, and expiry; 7-decimal arithmetic.
- **Relay (Node):** validation rules, idempotency, App Attest checks, partner adapters against sandboxes.
- **Client (Swift):** registration and assertion on device; CloudKit sync between two Apple IDs; MultipeerConnectivity drops; SharePlay with the fallback.
- **Testnet:** two physical devices, P2P USDC drops, claim links, and testanchor SEP-24 flows.
- **Mainnet canary ($1 to $5):** only after the partner items in section 5 are confirmed and the escrow is audited.

---

## 10. Hackathon scope (Stellar Hacks: Full Orbit, deadline 29 Dec 2026, 21:00 UTC+1)

Build on testnet:
1. Passkey smart account (Rust contract with OZ WebAuthn verifier) and a passkey-signed USDC drop.
2. Group split with live checkmarks, using the MultipeerConnectivity fallback.
3. Claimable escrow contract on testnet, with the deferred-link path stubbed.
4. Linq and Koywe adapters as typed interfaces with labelled mock responses. Say so in the README.

Out of scope: macOS menu bar, Android, streaming rules, mainnet.

The judging rewards working code, so the build starts now.

---

## 11. Decisions and open items

| ID | Item | Status | Recommendation |
|---|---|---|---|
| D1 | Android in first release | Decision | Apple-only first; validate with groups |
| D2 | Claim link for non-users | Decision | Option A: relay-held encrypted claim bound to phone |
| D3 | Recovery default | Decision | Second device passkey, with recovery key optional |
| D4 | Inbox key sync | Decision | Synced, after partner confirms `G…` need |
| D5 | Linq settlement chain and deposit type | Open | Obtain Linq partner docs and confirm Stellar |
| D7 | Swift passkey signing: SwiftPasskeyKit (experimental) vs own signer | Decision | Evaluate SwiftPasskeyKit for two days; fall back to own signer |
| P1 | Koywe Stellar support | **Blocker for LatAm** | Ask Koywe; evaluate SEP-24 anchors and Bitso Business |
| P2 | Linq public API and rate card | Open | Request partner documentation |
| P3 | Smart account derivation helper | Open | Confirm against OZ factory contract |

---
