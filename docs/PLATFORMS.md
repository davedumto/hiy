# Hiy platforms

Source of truth for where Hiy runs, how people get it and which key signs for them. Decisions: D-065 to D-072 in [DECISIONS](DECISIONS.md). Words: [GLOSSARY](GLOSSARY.md). Updated 19 Dec 2026. Testnet only.

**Status words used here.** *Built* means it exists in the repository and has been run on testnet. *Planned* means decided but not built. Nothing marked planned has been run.

## 1. Platforms (D-065)

- **macOS: Hiy for Mac.** The native Hiy app, distributed through GitHub Releases. It is not notarized, because there is no paid Apple Developer Program. First launch needs System Settings > Privacy & Security > "Open Anyway" (steps in the [README](../README.md)).
- **iPhone, Android and any non-Mac computer: Hiy web.** The Hiy web app in the browser, installable as a PWA. iPhone uses Safari; Android uses Chrome.
- **No native iOS or iPadOS app.** Without the paid program there is no TestFlight, no APNs push, no CloudKit, no Associated Domains and no App Attest.

## 2. Wallet keys (D-066)

- **Mac:** a Secure Enclave P-256 key behind Touch ID, with the Mac's password as the fallback (D-047). It is device-bound: no iCloud sync, no restore on a new Mac. Onboarding headline: "No sign-up. Just your Touch ID." Called a **Touch ID key** in this documentation.
- **Web:** a WebAuthn **passkey**: iCloud Keychain on iPhone, Google Password Manager on Android. The testnet `RP_ID` is `hiy-passkey.vercel.app` (D-046). A permanent domain must be chosen before real users, because a passkey is bound to its domain for good. The web app has to be served from that domain or a subdomain of it.
- **Same signature format.** Both sign P-256 over `authenticatorData || SHA256(clientDataJSON)` for the same smart-account contracts. The verifier does not check the origin or the rpIdHash (D-020), so the contracts cannot tell the two apart.

## 3. The table

| Platform | How users get Hiy | Wallet key | Sync / restore | Features available | Limitations |
|---|---|---|---|---|---|
| **Mac** (macOS 14+) | Download the app from GitHub Releases (planned; not yet published) and approve it with "Open Anyway" | Touch ID key (Secure Enclave, P-256) | None. Device-bound. Losing the Mac loses the key. | **Built (testnet):** create a wallet, balance, hiy to a Hiy user (one direct transfer), hiy to a phone number not on Hiy (a claim: accept, decline, refund after 24 h), tags, test-money faucet, saved faces. **Planned:** asks, voice notes, hiyves and bills, balance header redesign. | Not notarized. No restore on a new Mac. No push notifications (D-065); the app polls the relay. |
| **iPhone** | Open the web app in Safari, then Add to Home Screen | Passkey (iCloud Keychain) | The passkey syncs through iCloud Keychain. The wallet descriptor (D-032) is how a new device finds the wallet. **Planned.** | **Planned:** the same relay features as the Mac. **Not built.** | No native app. No APNs. Whether installed PWAs get web push is UNVERIFIED and not planned for the hackathon. Needs the https relay (D-071). |
| **Android** | Open the web app in Chrome, then Install | Passkey (Google Password Manager) | The passkey syncs through Google Password Manager. **Planned.** | **Planned:** as iPhone. **Not built.** | As iPhone. Passkey sync depends on the person's Google account setup (UNVERIFIED). |
| **Other computers** (Windows, Linux, a Mac that prefers the browser) | Open the web app in a current browser | Passkey (the browser's or the system's provider) | Depends on the provider. **Planned.** | **Planned:** as iPhone. **Not built.** | UNVERIFIED on each browser and provider; not part of the hackathon demo. |

## 4. Shared by both platforms

Mac and web users share one relay, the same contracts, tags, faces, hiys, asks, claims, hiyves and bills (D-067). A Mac user can hiy, ask and share a hiyve with a web user and the other way round. Today only the Mac half exists, so cross-platform use is **UNVERIFIED** until the web app is built.

- **One person, two wallets (D-068).** Someone on a Mac and a phone has two separate wallets, because the Mac key cannot sync to a phone. Hackathon guidance: one device per person. Planned for later: a phone passkey added as a second signer on the same smart account.
- **Ramps (D-069).** Linq (Nigeria, NGN) and Koywe (Latin America) sit behind relay adapters that both platforms use. For the hackathon both are mocked and labelled test mode on both platforms. Open: Koywe Stellar support (blocker for real LatAm ramps); Linq partner docs and rate card.
- **Invites (D-070).** One https link. The page offers "Open in Hiy for Mac" (the `hiy://` scheme) or "Continue on the web". The Mac app registers `hiy://` (D-096): `hiy://open`, `hiy://send?to=@tag&amount=5&reason=...`, `hiy://ask?from=@tag&amount=5`. The https invite page is not built.
- **Hosting (D-071).** The relay must be on the internet over https before anyone but the developer can use Hiy. `127.0.0.1` is for development only. **Hosted on Railway (testnet) since 2026-12-20**, see D-094 and `docs/ops/hosting.md`.
- **Audience (D-072).** Android users are served through the web app. This replaces "Android users are not served in the first release" in the VISION.

## 5. What does not exist on these platforms

| Not available | Because | Instead |
|---|---|---|
| iCloud sync of the wallet, CloudKit | no paid program | none on the Mac; the web passkey syncs through the browser's provider |
| Push notifications through APNs | no paid program | the app polls the relay |
| Universal Links, Associated Domains | no paid program | an https invite page with a `hiy://` button |
| App Attest | no paid program | per-IP and per-wallet limits, signed requests (D-064), sponsor allowlist (SPEC section 8) |
| TestFlight | no paid program | GitHub Releases for the Mac; the web app needs no store |

## 6. Open items

1. The permanent passkey domain (D-066).
2. The relay's host, domain and secrets handling (D-071).
3. Whether the `ios/HiyApp` target and iOS-only code stay in the repository (D-065, QUESTIONS).
4. Web push for installed PWAs: UNVERIFIED.
5. Adding a phone passkey as a second signer (D-068): needs a design.
