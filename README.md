# Hiy

A social payments app: send, ask for and share dollars with people you know. Testnet only for now.

| Folder | What |
|---|---|
| `ios/` | Hiy for Mac (Xcode project and the `HiyKit` Swift package) |
| `relay/` | The relay server (Node, TypeScript, Fastify), deployed to Railway |
| `contracts/` | Soroban contracts (Rust) |
| `shared/` | Copy (`shared/copy`) and the browser wallet core (`shared/core`) used by every platform |
| `web/passkey-domain/` | `hiy-passkey.vercel.app`: landing page, invite pages, the web app |
| `docs/` | Decisions (`DECISIONS.md`), glossary, plans, release and ops notes |
| `ops/` | Release, Railway, web deploy and dev scripts |

## Try it

| Where | What |
|---|---|
| https://hiy-passkey.vercel.app | the landing page (this host is the passkey's home, so it stays) |
| https://hiy-passkey.vercel.app/app | **Hiy web**: the app in a browser, installable as a PWA (testnet) |
| https://hiy-passkey.vercel.app/@dumto | an invite page: open Hiy for Mac, or continue on the web |

## Platforms

| Platform | How | Key | State |
|---|---|---|---|
| Mac (macOS 14+) | GitHub Releases, updates itself (Sparkle) | Touch ID key (Secure Enclave) | built, used daily on testnet |
| iPhone | Safari, then Share, Add to Home Screen | passkey (iCloud Keychain) | built; **not yet tried on a real iPhone** (`docs/web/device-test.md`) |
| Android | Chrome, then Install | passkey (Google Password Manager) | built; **not yet tried on a real Android** (`docs/web/device-test.md`) |
| Other computers | any current browser at `/app` | passkey of the browser or system | built; Chrome on a Mac is the one that has been looked at |

Details and limits: `docs/PLATFORMS.md`.

## What is real and what is mocked

| Thing | Real or mocked |
|---|---|
| Money moves (hiys, asks paid, bill shares paid) | **Real, on the Stellar test network.** Test money only. |
| Wallets: one passkey (web) or Touch ID key (Mac), a smart account on chain | **Real** |
| Tags, faces, asks, hiyves, bills, voice notes | **Real**, through the shared relay |
| Test money ("Get test money") | **Real test money** from the relay's faucet, once per wallet |
| Receive from outside Hiy (address and QR) | **Real**, with a warning: test network only |
| Add money from a bank, Cash out to a bank | **Mocked.** Shown as "Test mode"; no bank is connected and no real money moves (D-069, D-118) |
| Phone-number claims | Mac only for now |
| Push notifications | **Not built** on either app. Both check every few seconds while open. The web's push is UNVERIFIED (D-119) |
| Cross-platform (Mac to web and back) | Built on one relay; the live tests are in `docs/web/chrome-test.md` and are marked UNVERIFIED until run |

## Before you push (do this once per clone)

    ops/dev/install-hooks.sh

This makes git run `ops/dev/check.sh` before every push: the word lints, the relay, `shared/core` and web tests, the
type checks, and a rule that every shell script runs under bash with `set -euo pipefail`. If anything fails, the push is
blocked. Run it by hand any time with `ops/dev/check.sh`. The Swift tests are slower and run before a release.

Never pipe a test or lint command through `tail` or `head` in a script: it hides the exit code. Scripts use `set -euo pipefail`.

## Web builds

Web builds use Node 24 (`web/passkey-domain/.nvmrc`, and `engines` in its `package.json`), which Vercel also supports.
`ops/web/deploy.sh` switches to it for you with `fnm`.
