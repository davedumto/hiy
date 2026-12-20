# Hiy

Hiy makes money feel like something you do together: hiy a friend, ask for money, split a bill in a hiyve. Vision: [docs/Hiy_Product_Vision.md](docs/Hiy_Product_Vision.md). How it is built: [docs/Hiy_Technical_Specification.md](docs/Hiy_Technical_Specification.md). Decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Words: [docs/GLOSSARY.md](docs/GLOSSARY.md).

**Everything runs on Stellar testnet with test USDC. No real money moves. The cash-in and cash-out ramps (Linq for Nigeria, Koywe for Latin America) are mocked and marked test mode.** This is an entry for Stellar Hacks: Full Orbit.

## Using Hiy

| Platform | How you get Hiy | Wallet key | Status |
|---|---|---|---|
| **Mac** | Download the app from GitHub Releases, then approve it with "Open Anyway" (below) | Touch ID key (Secure Enclave), stays on that Mac | Built for testnet. The release disk image builds with `ops/release/build-mac.sh` (docs/releasing.md) and is on GitHub Releases. |
| **iPhone** | Open the Hiy web app in Safari and add it to your Home Screen | Passkey (iCloud Keychain) | Planned. Not built. |
| **Android** | Open the Hiy web app in Chrome and install it | Passkey (Google Password Manager) | Planned. Not built. |
| **Other computers** | Open the Hiy web app in a browser | Passkey | Planned. Not built. |

There is no native iPhone, iPad or Android app. Mac and web users will share one relay, the same contracts, tags, hiys, asks, claims, hiyves and bills. Someone using both a Mac and a phone has two separate wallets, because the Mac key cannot sync. Details: [docs/PLATFORMS.md](docs/PLATFORMS.md).

### Install Hiy for Mac

The Mac app is not notarized, because that needs the paid Apple Developer Program. macOS will block it the first time. You approve it once:

1. Download the Hiy disk image (`Hiy-<version>-mac.dmg`) from the [Releases page](https://github.com/davedumto/hiy/releases) and open it.
2. Drag `Hiy` onto the Applications shortcut in the window, then open Hiy from Applications. macOS says it cannot verify the app. Close that message.
3. Open System Settings > Privacy & Security and scroll to the Security section.
4. Find the message that Hiy was blocked and click **Open Anyway**.
5. Confirm with Touch ID or your Mac password, then open Hiy again and click **Open**.

You only do this once per download. Links like `hiy://send?to=@tag&amount=5` open the amount sheet filled in; nothing is sent until you confirm. Trying it on a second Mac: [docs/second-mac-test.md](docs/second-mac-test.md). Your wallet key is made on first launch ("No sign-up. Just your Touch ID.") and never leaves this Mac. If you lose the Mac you lose the key, so only use testnet money.

### Use Hiy on the web

Web app link: `<to be added when the web app is hosted>`. The web app is planned and not built. It needs the relay hosted over https first.

## What is real and what is mocked

| Part | Status |
|---|---|
| Money | **Test USDC on Stellar testnet.** No real money moves. |
| Smart wallets, hiys, asks, tags, hiyves and bills | **Real** on testnet: Soroban smart accounts signed by a Touch ID key, sponsored transactions through the relay. |
| Relay | **Real and hosted** on Railway (testnet), running in production mode. Testnet-only features, such as the test-money faucet, are on because the relay is told it runs on the testnet. |
| Hiys to a phone number that is not on Hiy | **Off on the hosted relay.** The escrow contract is real, but there is no SMS provider, so the phone code cannot be delivered and claims by phone number are unavailable until there is one. |
| Cash in and cash out (Linq, Koywe) | **Mocked**, shown as test mode. |
| Sign-in check of the device (App Attest) | **Not used.** Requests are protected by signatures, rate limits and daily caps, and the relay holds testnet funds only. |
| Notifications | **Built for arrivals.** While the app runs, a hiy or an ask that arrives plays a soft chime and shows a macOS notification (permission is asked for after the first hiy; no push service, so nothing arrives while the app is closed). |
| Recovery, permissions, search settings | **Not built.** Each screen says "coming after the hackathon". |
| Notes and voice notes on a hiy or an ask | **Real, but not private:** the relay stores them unencrypted on testnet. Plain chat messages are not built: a conversation has no text box until encrypted chat exists. |
| Mac app | Built, not notarized (see below). iPhone and Android: not built. |

## Running it from source

The Mac app talks to the hosted testnet relay by default (docs/ops/hosting.md). A relay on `127.0.0.1` is for development only. Steps for the Mac app and the relay: [docs/macos-app.md](docs/macos-app.md). Tests: `cd relay && npm test`, `cd ios/Packages/HiyKit && swift test`, `cd contracts && cargo test`.

## Repository

| Folder | What is in it |
|---|---|
| `contracts/` | Soroban contracts (Rust): the escrow for hiys to phone numbers not on Hiy |
| `relay/` | The relay (Node and TypeScript): sponsored transactions, tags, faucet, claims, ramp adapters |
| `ios/` | Hiy for Mac and the shared Swift package `HiyKit` (the folder name is historical; there is no shipped iOS app) |
| `web/` | The static passkey domain file for the web relying party (the web app itself is not built) |
| `shared/` | Screen copy and its lints |
| `docs/` | Vision, specification, decisions, glossary, platforms |
