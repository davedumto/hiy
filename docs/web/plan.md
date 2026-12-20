# Hiy web: landing page and web app (plan)

Written 2026-12-20, Part 0. Nothing here is built. Decisions: D-103 to D-112 in [DECISIONS](../DECISIONS.md). Words: [GLOSSARY](../GLOSSARY.md). Platforms: [PLATFORMS](../PLATFORMS.md). Testnet only.

## 1. What exists today

**The Vercel folder** (`web/passkey-domain/`): a static site and nothing else.

- `public/index.html`: a placeholder ("Hiy passkey domain.").
- `public/.well-known/apple-app-site-association`: `webcredentials` for `Y4W9MM8549.app.hiy.mac` and `...hiy.ios`. It is served as `application/json` by a header rule in `vercel.json`. It must keep working.
- `vercel.json`: `outputDirectory: public`, no framework, no build command.
- `.vercel/` (gitignored) links the folder to the existing project `hiy-passkey`. It is live at `https://hiy-passkey.vercel.app` (HTTP 200, and the association file answers). All web work deploys to this one project (L1).

**The relay** (`relay/`, Fastify, hosted on Railway): every route the web needs exists except two things.

- `POST /v1/accounts/predict` and `/deploy` already store the wallet's `credentialId` and 65-byte `publicKey` (table `accounts`). So "registering the descriptor" (L4) is what `deploy` already does. What is missing is a lookup by credential id: **new route `GET /v1/accounts/by-credential/:credentialId`** (public data only, per-IP limited).
- **There is no CORS at all.** The Mac app is not a browser and never needed it. A browser at `https://hiy-passkey.vercel.app` cannot call the relay until it answers with a locked allowlist (L9). **New:** an `onRequest`/`onSend` hook that allows exactly the web origin (and `http://localhost:5173` outside production), answers preflight, and sets no wildcard.
- The relay stages only `relay/` and `contracts/deployments` for Railway (`ops/railway/stage.sh`). Anything the relay needs at run time has to live in `relay/`.

**The reference implementation** of client logic is Swift (`ios/Packages/HiyKit/Sources/HiyStellar`, about 2,500 lines): `SmartAccountAddress`, `AuthDigest`, `SignaturePayload`, `WebAuthnSigner`, `InvocationGuard` and `EscrowInvocationGuard`, `SignedRequest`, and `RelayClient` (+ Claims, Asks, Hiyves, Tags, Voice). The Swift tests and `docs/vectors/` are the contract (D-010). The relay has an independent TypeScript version of the encoding (`relay/src/smartAccount.ts`, `accountAddress.ts`, `usdc.ts`) that the vectors already check.

**Design tokens:** `ios/Packages/HiyKit/Sources/HiyMacUI/Resources/colors.json` (surface, text, action, avatar tints, radius, type sizes and weights, tap target). There is no `shared/design/`. The web generates its CSS variables from this one file, so a change in the design reaches Mac and web together.

**Copy:** `shared/copy/en.json` (feature.screen.element keys, `{placeholder}` values) and its lints (`relay`: `npm run lint:copy`, `npm run test:copy`). The copy and glossary lints scan git-tracked files; the copy lint knows Swift screen folders only, so the web folders must be added (L10, Part A).

## 2. Stack and layout (no framework beyond the brief)

No web stack existed. **Amended by D-113: Next.js (App Router, static export) + TypeScript + React**, nothing else added without need. (The first version of the landing page used Vite; the paragraphs below that say Vite describe that version.)

- `web/passkey-domain/` becomes the Vite project (the existing Vercel root). Its old `public/` content moves into Vite's `public/` unchanged (`.well-known/...` is copied verbatim to the site root). `vercel.json` keeps the header rule and gains `buildCommand`, `outputDirectory: dist` and rewrites.
- Three entry pages (Vite multi-page): `index.html` (landing, no React, as little JS as possible for Lighthouse), `app/index.html` (the web app, React), `invite/index.html` (the invite page, tiny).
- Rewrites: `/app/*` to `/app/index.html`; `/h/:id` and `/@:tag` to `/invite/index.html`. The `.well-known` paths are not rewritten.
- `shared/core/`: new TypeScript package, **no Node built-ins**, runs in Node and the browser (see 3).
- Tests: `node --import tsx --test`, the relay's runner. `jsdom` only if a component test needs a DOM. **No Playwright, no browser downloads.** Real-browser checks are `docs/web/chrome-test.md`, run with Claude in the founder's own Chrome; every result there is UNVERIFIED until that run reports it.

## 3. Sharing code with the relay

Options considered:

| Option | Result |
|---|---|
| npm workspaces at the repo root, relay imports `shared/core` | One copy. But it changes the install layout and the Railway build, and the relay's run-time code would live outside `relay/`, which `stage.sh` does not ship. Risk to the live relay. |
| Web imports `relay/src/*` by relative path | Works for `usdc.ts` (pure). Fails for the rest: `smartAccount.ts` imports `node:crypto` and uses `Buffer`. Also couples the web build to the relay's folder. |
| **New `shared/core` for the web; the relay's modules stay as they are** (chosen) | The relay is not touched, so it cannot break. The same formulas now exist in Swift, in the relay's TypeScript and in `shared/core`, and the **same `docs/vectors` files** hold all three to the same bytes. A test in `shared/core` (Node only, not shipped) also runs every function against the relay's version on random inputs. |

`shared/core` modules (each tested against the vectors): `usdc` (base units, `bigint`, no floats), `address` (derivation), `digest` (auth digest, WebAuthn client data and signed message), `signature` (DER to raw r||s, low-S, the ScVal signature payload), `guard` (the invocation guard and the escrow guard, which throw the same typed refusals as Swift), `signedRequest` (the `hiy-signed-v1` text and its assertion), `copy` (placeholder filling over `shared/copy/en.json`), `tokens` (CSS variables from `colors.json`). Dependencies: `@stellar/stellar-base` (XDR, `Address`, `StrKey`; the part of the SDK the relay uses) and `@noble/hashes` (SHA-256 that works in Node and the browser). If `@stellar/stellar-base` is too heavy for the landing page's budget, only the app entry loads it; the landing page imports none of this.

## 4. Route map

| Path | What | Entry |
|---|---|---|
| `/` | Landing page | `index.html` (static) |
| `/app` and `/app/*` | The web app (onboarding, home, threads, hiyves, settings) | `app/index.html` (React, client routes) |
| `/h/{hiyveId}` | Invite to a hiyve: who invited you, "Open in Hiy for Mac" (`hiy://`), "Continue on the web" (`/app?invite=...`) | `invite/index.html` |
| `/@{tag}` | Invite from a person | `invite/index.html` |
| `/.well-known/*` | Unchanged | static |
| `/sw.js`, `/manifest.webmanifest`, icons | PWA (L8) | static |

The invite pages read the public `GET /v1/tags/:tag` (and the hiyve's public read) to say who invited you; they show nothing that is not already public. The invite is carried to `/app` in the query string and then kept in memory, never in a log.

## 5. Components (mapped to `docs/design/components.md`)

| components.md | Web component | Part |
|---|---|---|
| BalanceHeader | `BalanceHeader` (always visible; full, compact and chip) | C |
| ConversationRow, ConversationHeader | `FaceList`, `ThreadHeader` | D |
| ThreadActionButton, ModePicker | `ThreadActionButton`, `ModePicker` (Hiy / Ask) | D |
| HiyCardView, StatusChip, CardDetails | `HiyCard`, `StatusChip`, `DetailsSheet` (the only place an address appears) | D |
| AskCardView | `AskCard` | D |
| AmountSheet (and ask modes) | `AmountSheet` (large amount, on-screen keypad on touch, honey balance chip, over-balance guard) | D |
| Composer, VoiceButton, VoiceNoteBubble | `Composer`, `VoiceButton` (hold to record), `VoiceNoteBubble` | D |
| ChoosePayeeView, TagStepView, AddressChangeView | `ChoosePayee`, `TagStep`, `AddressChange` | C, D |
| TestMoneyRow, Test mode label | `TestMoneyRow`, `TestModeLabel` | C, F |
| HoneycombView, HiyveMembersCard, BillCardView, NewHiyveScreen, ShareBillScreen, HiyveMemberPicker | same names | E |
| SettingsMenuCard, BackChevron, WalletCardBackground, Wallet card glide | `SettingsMenu`, `BackChevron`, `WalletCard` (glide only with motion allowed) | C |

Onboarding screens mirror the Mac flow and its copy, with "Face ID or fingerprint" where the Mac says "Touch ID" (D-057).

## 6. The wallet on the web (L3, L4)

- **Create:** `navigator.credentials.create` with ES256, `residentKey: required`, `userVerification: required`, RP ID `hiy-passkey.vercel.app`. Public key from `response.getPublicKey()` (SPKI, 65-byte point extracted); if a browser lacks it, the attestation object is parsed instead (small CBOR reader). Address derived locally from `publicKey65 || credentialId` and checked equal to the relay's `predict` answer before anything is deployed.
- **Store:** IndexedDB holds only `{credentialId, publicKey, cAddress}` (L3). No key material exists to store: the private key never leaves the authenticator.
- **Sign:** every money action goes `prepare` (relay builds it) then the **web invocation guard** reads the authorization entry and refuses unless it says exactly "this account pays this person this amount of the canonical USDC and nothing else", then the passkey prompt with the digest as challenge, then DER to raw r||s with low-S, then `submit` (L9).
- **New browser (L4):** a passkey exists but IndexedDB is empty (a new browser, cleared storage, or Safari's cleanup of idle sites): one discoverable assertion gives `credentialId`; `GET /v1/accounts/by-credential/:id` returns the public key; the client re-derives the address and **rejects any mismatch**; only then is the descriptor saved. A second wallet is never created automatically; creation is always a tap on "Get started" after the check found nothing.
- Also handled: passkeys unsupported, the person cancels, no platform authenticator, an iframe or insecure context.

## 7. Live updates, voice, PWA (L6, L7, L8)

- **Live updates:** the same polling the Mac uses (`GET /v1/hiys`, asks, hiyves), faster while the app is visible, paused when hidden. Web push (L7) is a bonus for installed PWAs only and needs a push service (VAPID keys, a subscription table, a sender in the relay); it is UNVERIFIED until tried on real devices, and Part G decides how much of it to build.
- **Voice (L6):** `MediaRecorder`, preferring `audio/mp4`. **Open problem:** Chrome and Firefox may only produce WebM/Opus, which the Mac's player cannot open, and the relay would have to convert to m4a, which needs ffmpeg in the Railway image (`ops/railway/Dockerfile`). Part D checks what the founder's Chrome records, then either adds the conversion (an image change, its own relay deploy and test) or records the browser's limit honestly. Same limits as the Mac: 60 seconds, 1 MB.
- **PWA (L8):** manifest, icons, standalone display, a small hand-written service worker (no library): it caches the app shell and, offline, shows the last known balance marked **stale** with the time it was read, never `$0.00`.

## 8. Security (L9)

Strict CSP set in `vercel.json` (`default-src 'self'`, `connect-src` only the relay origin, no inline script, no third-party anything), plus `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'` and a `Permissions-Policy` that allows only what the app uses (microphone, clipboard-write, publickey-credentials-get/create). No analytics, no fonts from a CDN, no secrets in the bundle (the lint and the secret scan cover `web/`). The relay answers CORS for the web origin only.

## 9. What the web cannot do that the Mac can

- No Secure Enclave key: the wallet key is a passkey in the browser's provider (iCloud Keychain, Google Password Manager, a password manager). It syncs; the Mac key does not.
- No `hiy://` handler. A link from the web to the Mac app works through the invite page's button; the Mac cannot open web links into itself.
- No menu bar, no popover, no expanded window.
- No chime or notification while the page is closed, except web push on an installed PWA (UNVERIFIED). Browsers allow sound only after a tap; iPhone mutes it with the silent switch.
- No background polling: a closed tab learns of a hiy when it is opened.
- Storage can be cleared by the browser (Safari clears idle sites): that is why recovery (L4) exists.
- Voice recording depends on the browser's codec (6 above); autoplay of a received voice note needs a tap.
- The 15-second poll is the floor on a phone; battery and data matter more than on the Mac.

## 10. Parts, in order

| Part | Delivers | Done when |
|---|---|---|
| 0 | this plan and D-103 to D-112 | merged |
| A | `shared/core` with vectors byte-equal in the web build, the guard and the money maths; the lints extended to `web/` and `shared/core` | Node tests pass, lints 0; `chrome-test.md` section A |
| B | landing page and invite pages | Node tests (copy, links, OG tags), Lighthouse by the founder's Chrome; `chrome-test.md` section B; deployed |
| C | web app foundation: onboarding, recovery, PWA shell; relay: CORS and credential lookup, redeployed | onboarding state logic tested in Node; section C |
| D | hiys, asks, notes (text and voice), live updates | section D |
| E | hiyves and bills | section E |
| F | money in and out (test mode), Receive from outside Hiy | section F |
| G | PWA install, push decision, deploy, README and PLATFORMS and SPEC updates, `device-test.md` | section G |

Each Part runs on its own branch (`type/short-description`), merged with `--no-ff` and pushed when its Node tests and lints pass and its `chrome-test.md` section is written. Free disk is checked at the start of each Part; below 5 GB it stops. Build outputs are deleted when finished with.

## 11. Open questions

1. **CORS or a same-origin proxy.** The plan adds a locked CORS allowlist to the relay (L9). A Vercel rewrite of `/v1/*` to the Railway host would need no CORS and shrink `connect-src`, but puts Vercel in front of every money call. Default: CORS. Say if you prefer the proxy.
2. **Voice conversion needs ffmpeg in the relay image** if browsers only record WebM (6, section 7). Part D decides after looking at what the founder's Chrome records.
3. **The permanent domain** is still open (D-066). `hiy-passkey.vercel.app` is the testnet domain; every passkey made on it stays bound to it.
4. **Web push** needs a sender in the relay. Planned as a bonus only.
5. **`/@{tag}` rewrites** are the one route Vercel could treat unexpectedly; checked in Part B in the live deploy.
