Superseded where noted by /docs/DECISIONS.md. Sections marked "Updated 19 Dec 2026" were rewritten for the platform direction in D-065 to D-072; platforms are described in /docs/PLATFORMS.md.

# Hiy: Technical Specification

Terminology follows /docs/GLOSSARY.md. Older terms in this document: channel, split, table = hiyve; drop = hiy, or claim when held for a non-user.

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
| Mac client | Swift 6, SwiftUI, AppKit for the macOS menu bar (native app, GitHub Releases, not notarized) |
| Web client | The Hiy web app, a PWA (TypeScript, Next.js static export on Vercel, React). Built for testnet (D-116 to D-119); real-device results UNVERIFIED. |
| Relay backend | Node.js with TypeScript, `@stellar/stellar-sdk` |
| Smart contracts | Rust, compiled to Soroban WASM (`soroban-sdk`) |
| Smart account | OpenZeppelin Stellar Contracts (smart account and WebAuthn verifier) |
| Wallet key | Mac: Secure Enclave P-256 key behind Touch ID. Web: WebAuthn passkey. Same signature format. |
| Fee sponsorship | Implemented in code phase (see section 4.4) |
| Partners | Linq (NGN) and Koywe (LatAm) through the relay |

Soroban contracts must be written in Rust. The relay can be JavaScript, but it cannot write contracts.

Updated 19 Dec 2026: see D-065, D-066 and PLATFORMS.md.

---

## 1. Architecture and trust boundaries

```mermaid
flowchart LR
  subgraph Client["Clients: Hiy for Mac (Swift) and Hiy web (PWA)"]
    UI["Menu bar / browser UI"]
    ID["Touch ID key (Mac) or passkey (web)"]
    ST["Stellar engine"]
  end
  subgraph Relay["Minimal-state relay (Node.js + TypeScript)"]
    AA["Signed-request checks and rate limits"]
    FS["Fee sponsorship (code phase)"]
    LQ["Linq adapter"]
    KW["Koywe adapter"]
    DL["Invite page and OG host"]
  end
  subgraph Chain["Stellar (Soroban)"]
    SA["Smart account C..."]
    USDC["USDC SAC"]
    ESC["Claimable escrow"]
  end
  LINQ["Linq (NGN)"]
  KOY["Koywe (LatAm)"]

  UI --> ID
  UI --> ST
  ST --> SA
  ST --> USDC
  ST -->|sponsor requests| AA
  AA --> FS
  FS -->|relay-sourced submission| Chain
  LQ --> LINQ
  KW --> KOY
  ST -->|quotes and orders| LQ
  ST -->|quotes and orders| KW
  DL -->|claim records| ESC
```


Three layers. Hiy never holds user funds, private keys, or private conversations.

```
┌──────────────────────────────────────────────────────────────────────┐
│     Hiy for Mac (macOS 14+, Swift)   ·   Hiy web (PWA)             │
│  Menu bar / browser UI · Touch ID key or passkey · Stellar engine    │
│  (Soneso SDK on the Mac for RPC and XDR; direct Soroban invocation)  │
└───────────┬───────────────────────┬───────────────────────┬──────────┘
            │                       ▼                       ▼
            │                                     ┌──────────────────────┐
            │                                     │ Stellar network      │
            │                                     │ USDC (Circle SAC)    │
            │                                     │ Smart account (C…)   │
            │                                     │ Claimable escrow     │
            ▼                                       │ (Soroban, Rust)      │
┌──────────────────────────────────────────────────┴──────────────────────┐
│           Minimal-state non-custodial relay (Node.js + TypeScript)       │
│  Signed-request checks · rate limits · fee sponsorship      │
│  Linq adapter · Koywe adapter · invite page and OG preview host          │
│  * Never holds user keys, fiat, or stablecoin balances *                 │
└──────────────────────────────────────────────────────────────────────────┘
```

The relay stores partner order records, idempotency keys, rate-limit counters, tag reservations, signed-request nonces, and claim records (D2, option A). It must be hosted over https before anyone but the developer can use Hiy (D-071). It does not store private keys, fiat or stablecoin balances, or raw national IDs.

Updated 19 Dec 2026: see D-065, D-067, D-071 and PLATFORMS.md. There is no CloudKit and no App Attest on any platform.

---

## 2. Clients

This section describes the Mac client, which is built. The web client is planned; its shape is in PLATFORMS.md.

### 2.1 Targets

- **macOS 14+: Hiy for Mac.** One `NSStatusItem` for the app (a popover and an expandable window), not `MenuBarExtra`. Distributed through GitHub Releases, not notarized (first launch: "Open Anyway"). Built.
- **iPhone, Android and other computers: Hiy web.** A PWA, installed from Safari on iPhone and from Chrome on Android. Built for testnet (Parts C to G of the web plan); not yet tried on a real phone.
- **No native iOS or iPadOS app** (D-065). The `ios/HiyApp` target is not a shipped product.
- **Optional:** macOS 26 features behind availability checks.

Updated 19 Dec 2026: see D-065 and PLATFORMS.md.

### 2.2 Stellar SDK

**[PARTIAL]** Soneso `stellar-ios-mac-sdk` is at 3.4.7 (Swift Package Manager `from: "3.4.7"`). Its published platform minimums are iOS 13 and macOS 10.15; our targets are higher. It supports Horizon, Soroban RPC, and invoking contracts, and it covers 17 SEPs.

The SDK **does not yet support passkey smart wallets** officially. Its maintainers say they are working on it, and they offer an experimental `SwiftPasskeyKit`. Decision D7 below covers this.

Unverified: the builder names in v2 (`OZSmartAccountBuilders`, `SmartAccountUtils.deriveContractAddress`). `OZSmartAccountBuilders` exists in the SDK documentation as a signer-builder utility. The derivation helper is not confirmed.

### 2.3 Apple dependencies

Without the paid Apple Developer Program the Mac app uses only what a free Personal Team allows (D-065):

- **Secure Enclave and Keychain** for the wallet key, with `.userPresence` access control (Touch ID, password fallback). Device-bound.
- **App Sandbox** with outgoing network access.
- **Microphone usage description**, and (if used) speech recognition, for voice notes and the voice intent parser. Planned.
- **Local network and Bonjour** (`_hiy-nearby._tcp`) for Nearby between Macs. Planned.

**Not available, and not used:** CloudKit (`iCloud.app.hiy.shared`), Associated Domains (`webcredentials`, `applinks`), App Attest, push through APNs, TestFlight, and the `group-session` entitlement.

Updated 19 Dec 2026: see D-065 and PLATFORMS.md.

---

## 3. Identity and passkey wallet

### 3.1 Identity and contact discovery

- There is no sign-up and no server-side account. A person is a wallet and a name they choose.
- A person is found by an exact **tag** (`@name`, reserved through a signed request to the relay; D-064) or by a full phone number. There is no address book upload, no prefix search and no CloudKit discovery.
- Profile data (name, tag, wallet address) is public to people who look the person up by exact tag or phone number. Nothing else is shared. Name and picture on the Mac come from the Mac user account, not iCloud (D-045).

Updated 19 Dec 2026: see D-064, D-065 and PLATFORMS.md. The earlier text relied on CloudKit user discoverability and is no longer used.

### 3.2 Wallet key and smart account

Updated 19 Dec 2026: see D-066 and PLATFORMS.md. The diagram and the registration steps below describe the **web passkey** flow. On the Mac the key is a Secure Enclave P-256 key behind Touch ID (D-047): the app creates it directly, there is no relying party and no iCloud Keychain, and everything from step 4 on is the same. Both produce the same signature format for the same contracts.

```mermaid
sequenceDiagram
  actor U as User
  participant A as Hiy web app
  participant AP as Browser WebAuthn
  participant R as Relay
  participant C as Stellar (Soroban)

  U->>A: Tap "Create wallet"
  A->>AP: Create credential (rp: hiy-passkey.vercel.app, WebAuthn)
  AP->>U: Face ID, Touch ID or fingerprint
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

**Smart account [PARTIAL].** The recommended framework is OpenZeppelin Stellar Contracts (Rust), which includes a WebAuthn verifier and smart account with context rules and signers. Two TypeScript SDKs wrap it (Smart Account Kit, recommended for new projects; and the legacy Passkey Kit). The Mac client is Swift and calls the contracts directly with its own signer (D-001, D-026). The web client can use a TypeScript SDK or the same direct calls (not chosen).

**Registration flow (web):**
1. Call `navigator.credentials.create` with relying party `hiy-passkey.vercel.app` (testnet, D-046). A permanent domain is chosen before real users.
2. Use a random user handle, not an account identifier.
3. Face ID, fingerprint or Touch ID once. The passkey syncs through iCloud Keychain on iPhone and Google Password Manager on Android.
4. Extract the 65-byte uncompressed P-256 key and the credential ID.
5. Derive the smart account `C…` address deterministically from the credential ID and salt [PARTIAL: confirm the derivation the OZ factory uses].
6. Deploy lazily on the first outbound transaction or claim, sponsored by the relay. Until then, the derived `C…` address can already receive USDC through the Stellar Asset Contract (SAC).

**Registration flow (Mac):** the app creates a P-256 key in the Secure Enclave (access control `.userPresence`, this device only), extracts the 65-byte public key, and continues from step 5. There is no credential ID from a provider; the app uses its own.

### 3.3 Classic `G…` rails and the inbox key [PARTIAL]

Updated 19 Dec 2026: see D-003 (no inbox key) and D-066. Nothing is stored in iCloud Keychain; this section is design history.

Stellar classic `G…` accounts use Ed25519, so passkeys cannot sign for them directly.

**Evidence from research:** a public repository (`Rinku-Labs/linq-stellar`) describes Linq-style Stellar settlement where the payer sends USDC to a single-use Stellar account, Linq disburses NGN, and the USDC is swept to treasury, with sponsored reserves returned on merge. This suggests Linq's Stellar deposit addresses are classic accounts. It is a third-party repository, not Linq's documentation. Confirm with Linq [OPEN].

**Design:**
- If a partner requires `G…`, the inbox keypair is an Ed25519 key the app creates, stored in iCloud Keychain.
- **Storage [CORRECTED]:** `kSecAttrSynchronizable` cannot be combined with hardware-only accessibility, so the inbox key uses `kSecAttrAccessibleWhenUnlocked`. It syncs with the passkey. [DECISION D4]
- **Outbound to `G…`:** one passkey-signed flow moves USDC from `C…` to the inbox `G…` and then to the partner deposit address, with fees sponsored.

### 3.4 Recovery

Updated 19 Dec 2026: see D-066, D-068 and PLATFORMS.md.

- **Web:** the passkey, restored by the person's passkey provider (iCloud Keychain or Google Password Manager). A new browser finds the wallet through the synced public descriptor (D-014, D-032). Planned, not built.
- **Mac:** none. The Secure Enclave key cannot leave the Mac and does not sync. A new Mac starts a new wallet; losing the Mac loses the key. Hackathon guidance: one device per person.
- **One person on both platforms:** two separate wallets. Planned for later: add a phone passkey as a second signer on the same smart account (the address depends on the full signer set, D-015, so this needs a design).
- **Policy:** adding or removing signers requires an existing signer.

The "Apple contact guardian" idea from v1 is removed; no such platform mechanism exists. [DECISION D3]

---

## 4. Money: contracts and transactions

### 4.1 USDC transfer

Updated 19 Dec 2026: see D-065 and PLATFORMS.md. In the diagram, read "Face ID" as Touch ID (Mac) or the passkey prompt (web), and "CloudKit" as the relay's event list.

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
  A->>R: POST /v1/tx/sponsor (assertion, idempotency key)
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

Updated 19 Dec 2026: see D-065. Read "App Attest" and "CloudKit" anywhere in section 4 (including the diagrams) as the relay's own limits and the relay's event list. D-005 and D-021 already describe the relay as the transport.

Fee sponsorship (paying network fees on the user's behalf) is implemented in the code phase and is out of scope for this document. The requirements it must meet are:

- Sponsor only allowed contracts (USDC SAC, the user's smart account, the escrow) and allowed functions (`transfer`, `deploy`, `claim`, `reclaim`).
- Enforce resource and fee limits from configuration.
- Require a daily quota per wallet and per IP, and an unused idempotency key. (No App Attest: D-065.)

### 4.5 Deferred claim links [CORRECTED]

Updated 19 Dec 2026: see D-070. The invite is one https link with "Open in Hiy for Mac" or "Continue on the web". The Universal Link and App Store install discussion below is history; there is no iOS app.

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

Updated 19 Dec 2026: see D-069. Both partners are mocked and shown as test mode on both platforms for the hackathon. In the diagram, read "Face ID" as Touch ID or the passkey prompt and "Silent push" as the client polling the relay.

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

Updated 19 Dec 2026: see D-070 and PLATFORMS.md. Planned, not built.

- An invite is **one https link**. The page it opens offers "Open in Hiy for Mac" (the `hiy://` custom URL scheme, which the Mac app must register) or "Continue on the web".
- Open Graph tags for link scrapers.
- Sharing: macOS uses `NSSharingService(named: .composeMessage)` and `NSSharingServicePicker`; the web uses the Web Share API where the browser has it, and a copy button otherwise.
- No Universal Links, no Associated Domains, no `MFMessageComposeViewController`.

### 6.2 Nearby drops (MultipeerConnectivity) [CORRECTED]

Updated 19 Dec 2026: see D-065. Planned only between two Macs. It does not work between a Mac and a browser, and the web has no equivalent; a tag or an invite link replaces it there.

- **Service type:** `hiy-nearby` (10 characters). Rules: 1 to 15 characters, lowercase ASCII letters, digits, and hyphens, at least one letter, no leading or trailing hyphen [CONFIRMED].
- **Bonjour:** `NSBonjourServices` lists `_hiy-nearby._tcp` [CONFIRMED: Apple's guidance is underscore prefix plus `._tcp`]. The `_udp` entry from v2 is removed.
- Broadcast only rotated, ephemeral metadata. Exchange a signed `{stellarAddress, ephemeralNonce}` over the encrypted session, and require Touch ID before settlement.

### 6.3 Group splits (SharePlay over AirDrop) [CONFIRMED with conditions]

Updated 19 Dec 2026: see D-065. SharePlay needs the `group-session` entitlement, which a free team does not have, and there is no iOS client, so SharePlay is **not used**. A hiyve is shared by an invite link or a join code through the relay (D-067), on both platforms. The text below is kept for history.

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
- The AI never signs. Output fills a confirmation sheet, and only Touch ID (Mac) or the passkey prompt (web) executes. On-device Foundation Models apply to the Mac client only (macOS 26); the web client has no equivalent in the hackathon.
- Receipts use Vision (`VNRecognizeTextRequest`), and FX always comes from a live relay quote.

---

## 8. Security controls

Updated 19 Dec 2026: see D-065, D-066 and PLATFORMS.md. App Attest is removed (no paid program). Its job, keeping the sponsor from being drained, is done by the controls below.

- **Signed requests (D-064):** writes that change state for a wallet (tag reserve and change, later session open) carry a WebAuthn assertion over `hiy-signed-v1\n{action}\n{address}\n{subject}\n{nonce}\n{expiresAt}`. The relay requires user presence and verification, proves the key belongs to the address, accepts each nonce once, and caps the lifetime at 300 seconds. The same check works for a Mac Touch ID key and a web passkey.
- **Every money movement is signed on the device** by the wallet key. The relay never holds a key that can move user money.
- **Canonical USDC only:** one constant per network.
- **No blind signing:** the user sees destination, amount, token, and the local-currency equivalent before Touch ID or the passkey prompt.
- **Idempotency:** a UUID stored before every partner call and sponsor request.
- **Sponsor abuse:** per-wallet and per-IP limits, daily caps, and a Soroban invocation allowlist (D-022, D-028). Weaker than device attestation: a script can ask for a fresh wallet. Accepted for testnet; revisit before mainnet.
- **Hosting:** the relay is reachable only over https once hosted (D-071). The development one-time-code sender (`HIY_DEV_OTP`) is refused in production, and testnet-only features need `HIY_NETWORK=testnet` (D-095).
- **Minimal data:** partner KYC stores only status values.

---

## 9. Test plan

- **Contracts (Rust):** passkey verification on testnet, escrow create, claim, reclaim, and expiry; 7-decimal arithmetic.
- **Relay (Node):** validation rules, idempotency, signed-request checks, partner adapters against sandboxes.
- **Mac client (Swift):** Secure Enclave key creation and assertion on device; MultipeerConnectivity between two Macs (planned). **Web client:** passkey registration and assertion in Safari and Chrome (planned). Updated 19 Dec 2026: see D-065.
- **Testnet:** two devices (Mac to Mac, then Mac to web), P2P USDC drops, claim links, and testanchor SEP-24 flows.
- **Mainnet canary ($1 to $5):** only after the partner items in section 5 are confirmed and the escrow is audited.

---

## 10. Hackathon scope (Stellar Hacks: Full Orbit, deadline 29 Dec 2026, 21:00 UTC+1)

Updated 19 Dec 2026: see D-065 to D-072 and PLATFORMS.md. Status as of 19 Dec 2026.

Build on testnet:
1. Smart account (Rust contract with OZ WebAuthn verifier) and a USDC hiy signed by the wallet key: Secure Enclave key behind Touch ID on the Mac. **Built.** The web passkey path is planned.
2. Claimable escrow contract on testnet for people not yet on Hiy, with the phone attestation. **Built.** The invite link (D-070) is planned.
3. Tags, faces and the test-money faucet. **Built** (D-064).
4. Group split with live checkmarks (a hiyve), voice notes and asks. Planned, not built. Join by link or code through the relay, not SharePlay.
5. The Hiy web app (PWA) and the relay hosted over https. **Built (testnet).** Device tests UNVERIFIED: `docs/web/device-test.md`.
6. Linq and Koywe adapters as typed interfaces with labelled mock responses, shown as test mode on both platforms. Say so in the README.

Out of scope: a native iOS or iPadOS app, a notarized Mac build, Apple-native sync (CloudKit, iCloud), App Attest, APNs push, streaming rules, mainnet.

The judging rewards working code, so the build starts now.

---

## 11. Decisions and open items

Updated 19 Dec 2026: see D-065 to D-072 and PLATFORMS.md. Added rows below.

| ID | Item | Status | Recommendation |
|---|---|---|---|
| D1 | Android in first release | Closed (D-072) | Served through the web app, installed as a PWA in Chrome |
| D2 | Claim link for non-users | Decision | Option A: relay-held encrypted claim bound to phone |
| D3 | Recovery default | Decision (updated 19 Dec 2026, D-066, D-068) | Web: the passkey provider restores it. Mac: no restore. Later: a phone passkey as a second signer |
| D4 | Inbox key sync | Decision | Synced, after partner confirms `G…` need |
| D5 | Linq settlement chain and deposit type | Open | Obtain Linq partner docs and confirm Stellar |
| D7 | Swift passkey signing: SwiftPasskeyKit (experimental) vs own signer | Closed (D-001) | Own signer |
| P1 | Koywe Stellar support | **Blocker for LatAm** | Ask Koywe; evaluate SEP-24 anchors and Bitso Business |
| P2 | Linq public API and rate card | Open | Request partner documentation |
| P3 | Smart account derivation helper | Open | Confirm against OZ factory contract |
| D8 | Permanent passkey domain | Open | Choose before real users; passkeys are bound to the domain (D-066) |
| D9 | Relay host, domain and secrets handling over https | Open | Required before anyone but the developer can use Hiy (D-071) |

---
