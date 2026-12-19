# Copy and naming: discovery (Phase 1)

Updated 19 Dec 2026: this file is a record of the copy as it was on that day. Its iPhone, iCloud and Face ID rows (for example section 2.7) describe screens for platforms the project no longer ships: there is no native iOS app and the Mac headline is now "No sign-up. Just your Touch ID." (D-065, D-066, PLATFORMS.md). The keys it lists are kept in `shared/copy/en.json`.

Written 19 December 2026 on branch `docs/copy-discovery`. Nothing in the code was edited to produce this file.

Brief: the "COPY AND NAMING FIX" session. Decisions B1 to B10 and the copy deck are in that brief; they are recorded in `DECISIONS.md` at the start of Phase 2, not here.

## 0. How this was produced, and what is verified

Everything below was read from the repo or counted with a script run on the working tree at `main` (`4de70fb`). Counts exclude `node_modules`, `dist`, `.build`, `target`, `checkouts`, `test_snapshots` and the untracked `Hiy-design-assets/`.

| Claim | How it was checked |
|---|---|
| Every Swift string literal in `HiyMacUI`, `HiyOnboardingUI`, `HiyMac/` | Script over the source files, then read by hand per screen. Interpolations such as `\(flow.recipient.name)` are removed before matching banned words, because the visible text does not contain them. |
| Retired-term counts by layer (section 3) | Script, regexes in section 3. They are raw text hits, not distinct identifiers. Distinct identifier counts are given separately. |
| Baseline tests (section 7) | `swift test`, `npm test`, `scripts/test.sh` run on `main` before any edit. |
| Which strings came from Hoy | **UNVERIFIED.** See section 4. |

## 1. Where copy lives today

There is no copy system. No `.xcstrings`, `.strings`, `Localizable*` or key table exists anywhere in the repo (searched `ios/`, `web/`, `relay/`). All product copy is inline string literals.

| Surface | Where | Form | Key style | Tested as copy |
|---|---|---|---|---|
| Mac onboarding | `HiyMacUI/Model/MacOnboardingScreen.swift` | One pure struct. `screen(for: OnboardingState)` returns title, message, hint, banner and buttons as Swift literals. Views only draw it. | none | yes, `MacOnboardingScreenTests` |
| iOS onboarding | `HiyOnboardingUI/OnboardingScreen.swift`, `OnboardingView.swift` | Same pattern, a second near-copy of the Mac struct, with "Face ID" and "iPhone". | none | yes, `OnboardingScreenTests` |
| Mac screens | `HiyMacUI/Views/{RootViews,ThreadViews,SendViews,OtherViews,OnboardingFlowView,Components}.swift` | Literals inside SwiftUI `Text(...)`, `Button(...)`, `.accessibilityLabel(...)` | none | partly, through `AppModel` state in `AppModelTests`, `AppModelPaymentsTests`, `SendFlowTests` |
| Mac menu | `HiyMacUI/AppKit/MenuBarController.swift:239-276` | `NSMenuItem` titles | none | no |
| Mac error and status text | `Logic/SendService.swift:139-173`, `Logic/RelayPaymentsRepository.swift:96-124`, `Logic/AppModel.swift`, `Logic/Payments.swift`, `Logic/DayLabel.swift` | Literals returned as `SendFailure.message` or card status | none | yes, several tests compare the text |
| Sample data | `HiyMacUI/Model/SampleData.swift` | Names, messages and amounts for the labelled sample channels | none | in snapshots |
| Relay | `relay/src/server/*.ts` | `new ApiError(code, "english sentence")` | `ErrorCode` strings (`policy_denied`, `expired`, ...) | yes, tests assert codes, some assert messages |
| Phone code delivery | `relay/src/server/otp.ts` | Only a dev sender that writes `{phone, code}` JSON to a file. **No SMS body text exists.** | n/a | n/a |
| Static Vercel folder | `web/passkey-domain/public/index.html` | One line: `<p>Hiy passkey domain.</p>`, title `Hiy`. Plus the AASA JSON (no copy). | n/a | no |

The relay's `message` strings are developer-facing English. The app maps by `code` and shows its own words (`SendService.failure(for:)`, `RelayPaymentsRepository.failure(for:op:)`). There is **one leak**: `SendService.swift:139` passes the relay's `current.failure?.message` to the screen unchanged. Its fallback is the plain "The payment did not go through." The relay text there can be "the transaction failed on chain", which breaks B6. It is a Phase 2 fix.

### Conventions in the repo that the plan reuses

- **A canonical file in the repo plus a bundled copy plus a byte-equality test.** This already exists twice: `contracts/deployments/testnet.json` to `HiyCore/Resources/testnet.json` (test `NetworkConfigTests`), and `Hiy-design-assets/tokens/colors.json` to `HiyMacUI/Resources/colors.json` (test `ThemeTests`). Both use `.copy(...)` resources in `Package.swift` and `RepoFiles.repoFile(...)` in the tests.
- **Dotted names** exist only inside `colors.json` (`surface.fill2`, `text.primary`, `type.sizes.body`).
- **Swift naming:** screens are `<Thing>View` or `<Thing>Screen`, grouped in `Views/` by feature (`SendViews.swift`, `ThreadViews.swift`). Onboarding states are `MacOnboardingScreen.Kind`.
- **Tests:** XCTest in `ios/Packages/HiyKit/Tests`, node:test in `relay/src/**/*.test.ts`, `cargo test` in `contracts`. There is no separate lint tool.

## 2. Every user-facing string

"Key" is the proposed key (B5, `feature.screen.element`) because no key exists today. A dash means the string stays out of the canonical file (sample content, logs, accessibility-only, debug). "Deck" names the deck line it matches by meaning.

### 2.1 Onboarding (Mac): `MacOnboardingScreen.swift`, `OnboardingFlowView.swift`

| Location | Text | Key | Deck |
|---|---|---|---|
| MacOnboardingScreen:56 | Hiy | onboarding.launch.wordmark | - |
| :59 | No sign-up. Just your iCloud. | onboarding.welcome.title | Welcome title |
| :59 | One Touch ID. No passwords, no seed phrase. | onboarding.welcome.body | Welcome body |
| :60 | Create my wallet | onboarding.welcome.cta | Welcome cta |
| :51 | Something went wrong. Please try again. | error.generic | Shared errors, generic |
| :62 | Setting up your wallet | onboarding.busy.title | - |
| :80 | Finding your wallet | onboarding.finding.title | - |
| :65 | Keychain (tile word) | onboarding.keychain.tile | - |
| :65 | Turn on iCloud Keychain | onboarding.keychain.title | - |
| :66 | Hiy keeps your wallet key safe in iCloud Keychain. Turn it on in Settings, then come back. | onboarding.keychain.body | - |
| :67 | Where to go | onboarding.keychain.hint.title | - |
| :67 | System Settings › your name › iCloud › Passwords and Keychain | onboarding.keychain.hint.path | - |
| :68, :73 | Open Settings | onboarding.keychain.cta, onboarding.passcode.cta | - |
| :68, :73, :78, :85, :94, :99 | Try again | onboarding.*.retry | - |
| :71 | Passcode (tile word) / Set a device passcode | onboarding.passcode.tile / .title | - |
| :71 | Touch ID and passkeys need a passcode on this device. | onboarding.passcode.body | - |
| :72 | Where to go / System Settings › Touch ID & Password | onboarding.passcode.hint.title / .path | - |
| :77 | iCloud (tile word) / Still syncing from iCloud | onboarding.syncing.tile / .title | Shared errors, syncing (meaning) |
| :78 | Your wallet is on its way from iCloud. This can take a moment. | onboarding.syncing.body | - |
| :83 | Paused (tile word) / This looks like a different wallet | onboarding.conflict.tile / .title | - |
| :84 | The passkey on this Mac doesn't match the wallet saved in your iCloud. Hiy won't change either. | onboarding.conflict.body | - |
| :85, :90 | Contact support | onboarding.conflict.support, onboarding.paused.support | - |
| :88 | We paused your wallet to keep it safe | onboarding.paused.title | Shared errors, safety stop |
| :89 | Sending is turned off while we look into a setup problem. Your money is not lost. | onboarding.paused.body | Shared errors, safety stop (meaning) |
| :93 | Setup (tile word) / Couldn't set up your wallet | onboarding.setup.tile / .title | - |
| :93 | Hiy couldn't work out your wallet address. Keep Hiy open and try again. | onboarding.setup.body | - |
| :97, :98 | Couldn't save your wallet / Your passkey was created, but Hiy couldn't save your wallet details. Keep Hiy open and try again. | onboarding.save.title / .body | - |
| :102 | What should friends call you? | onboarding.name.title | Name title |
| :103 | Continue / Skip | onboarding.name.cta / .skip | Name cta / skip |
| OnboardingFlowView:92 | Your name (field placeholder) | onboarding.name.placeholder | - |
| :144 | Your wallet is ready | onboarding.created.title | no deck line (see 5) |
| :145 | $0.00 · ready to receive | onboarding.created.body | no deck line |
| :118 | Hiy (wordmark) | onboarding.launch.wordmark | - |

### 2.2 Home, lists and menu: `RootViews.swift`, `OtherViews.swift`, `ThreadViews.swift`, `MenuBarController.swift`

| Location | Text | Key | Deck |
|---|---|---|---|
| OtherViews:20 | Your balance | home.balance.label | - |
| :23 | Receive | home.receive.cta | - |
| :28 | You can receive money right away. | home.empty.body | Home empty (meaning) |
| :29, RootViews:147 | Show sample channels | home.sample.show | - |
| :41 | $0.00 | - (amount) | - |
| :44 | Couldn't read your balance / Showing your last balance | home.balance.failed / home.balance.stale | - |
| :62 | Copied | common.copied | - |
| :16, RootViews:116, :218 | Settings | home.settings | - |
| RootViews:114 | Search | home.search | - |
| :115 | New payment | home.hiy | Home "Hiy" |
| :121, :209, ThreadViews:17 | Channels / All channels | home.list.title | - |
| :125 | Hosting {n} of {limit} | home.hiyve.limit | - |
| :137 | Host a channel | home.hiyve.start | Home "Start a hiyve" |
| :138 | Invite people with a link. | home.hiyve.start.body | - |
| :146 | No channels yet. | home.list.empty | Home empty |
| :186 | 9:14, 08:30, Mon, Sun (sample times) | - | - |
| :190 | Split · $36 of $120 | home.list.preview.hiyve | - |
| :194 | Voice note (0:SS) | home.list.preview.voice | - |
| :195 | {reason} · {amount} | - (format) | - |
| :199 | No messages yet | home.list.preview.empty | - |
| :214, :216 | New payment / Wallet (list rows) | home.hiy, home.balance.row | - |
| ThreadViews:42 | Collapse to the menu bar / Expand to a window | home.window.collapse / .expand | - |
| :35 | 2 pinned | home.pinned | - |
| :293 | Note to self... / Note to {title}... | home.note.self / home.note.other | - |
| :300-302, :307 | Send money / Receive / Wallet / Add: send money, receive, wallet | home.add.* | - |
| :310 | Send (button) | home.note.send | - |
| :79 | {n} hiy didn't send | hiy.send.failedCount | - |
| :96 | You're offline. Payments send when you're back. | error.offline.thread | Shared errors (offline, not in deck) |
| MenuBarController:239,240,275 | New channel… / New channel | menu.hiyve.new | Home "Start a hiyve" |
| :243 | Search… | menu.search | - |
| :244 | More channels | menu.more | - |
| :255 | Open Hiy | menu.open | - |
| :256 | Settings… | menu.settings | - |
| :257 | Quit Hiy | menu.quit | - |
| :54, :58, :72 | Hiy (status item title / accessibility) | menu.title | - |

### 2.3 Sending a hiy: `SendViews.swift`, `SendFlow.swift`, `SendService.swift`

| Location | Text | Key | Deck |
|---|---|---|---|
| SendViews:13 | New payment / Cancel | hiy.send.title / hiy.send.cancel | - |
| :16 | Search people and groups | hiy.send.search | Sending search |
| :18, :36 | Groups / People | hiy.send.section.hiyves / .faces | - |
| :50, :51 | Or paste a testnet address / G… or C… | hiy.send.paste / hiy.send.paste.placeholder | - |
| :53 | People and groups are sample data | hiy.send.sampleNote | - |
| :73 | That isn't a Stellar address. | hiy.send.paste.invalid | - |
| :123 | Amount | hiy.send.amount.label | - |
| :124 | To {name} | hiy.send.amount.title | Sending amount title "Hiy {name}" |
| :126 | Free between Hiy users | hiy.send.fee | - |
| :130, :161 | Next | hiy.send.next | - |
| :138 | Not enough in your wallet | hiy.send.amount.insufficient | - |
| :139 | That's your own wallet | hiy.send.amount.self | - |
| :140 | This person can't receive yet | hiy.send.amount.cannotReceive | - |
| :152, :154 | Reason / To {name} | hiy.send.note.label / .title | - |
| :156 | What's it for? | hiy.send.note.placeholder | Sending note |
| :157 | Taxi from the airport (example) | hiy.send.note.example | - |
| :158 | Required. Keep it short. | hiy.send.note.help | - |
| :172 | Review | hiy.send.confirm.title | Sending confirm title "Hiy {name} {amount}?" |
| :174-182 | To / Amount / Reason / Fee / Free between Hiy users / Total | hiy.send.confirm.* | - |
| :185 | You're offline. Hiy will send when you're back. | error.offline.send | - |
| :188 | Send {amount} with Touch ID | hiy.send.confirm.cta | Sending confirm cta "Hiy with Touch ID" |
| :206 | Sending | hiy.send.sending | - |
| :219, :220 | Sent / Sent to {name} | hiy.send.success.title | Sending success "You hiy'd {name} {amount}" |
| :221 | {amount} · {reason} | - (format) | - |
| :222 | Done | hiy.send.success.done | - |
| :236, :237 | Didn't send | hiy.send.failed.title | Sending failed |
| :240, :241 | Try again / Close | hiy.send.failed.retry / .close | - |
| SendService:139-173 | 12 failure sentences (see code) | error.send.* | Shared errors |
| AppModel:260, :530, :533 | Sending is off until your wallet is ready. / Your wallet isn't ready yet. / Hiy couldn't open your passkey. Nothing was sent. | error.wallet.notReady, error.passkey.open | - |
| Payments:109, :112 | Payments aren't available. | error.payments.unavailable | - |

### 2.4 Receiving and claim: `ThreadViews.swift` (cards), `RelayPaymentsRepository.swift`

| Location | Text | Key | Deck |
|---|---|---|---|
| ThreadViews:160 | You hiy'd {name} / {name} hiy'd you | hiy.send.card.title / hiy.receive.title | Receiving title |
| :176 | Sending | hiy.send.card.sending | - |
| :178 | Sent / Sent (sample) | hiy.send.card.sent | - |
| :183, :186 | Didn't send / Retry | hiy.send.card.failed / .retry | Sending failed |
| :222, :223 | Accept / Decline | hiy.receive.accept / .decline | - |
| :201 | Accepted / Accepted (sample) | hiy.receive.accepted | - |
| :203 | Declined / Declined. {amount} is back with you | hiy.receive.declined / hiy.send.declined | - |
| :208 | Waiting for {name}. Refunds in {countdown} | claim.waiting | Claim pending |
| :212 | Not claimed. Refunding {amount} | claim.refunding | - |
| :214 | Not claimed. {amount} is back with you | claim.refunded | Claim refunded |
| :216 | Not accepted in time. {name} got it back | hiy.receive.expired | - |
| AppModel:356 | Accepting / Declining | hiy.receive.accepting / .declining | - |
| AppModel:468-479 | To {name} / Waiting · {reason} / Declined by {name} / Not claimed / Back from {name} / From {name} | balance.history.* | - |
| RelayPaymentsRepository:96-124 | 8 settle failure sentences | error.settle.* | Shared errors |
| DayLabel:6-22 | Today / Yesterday / {h}h {m}m / {m}m | common.day.*, common.countdown.* | - |

### 2.5 Hiyve (sample card only): `ThreadViews.swift`, `SampleData.swift`

| Location | Text | Key | Deck |
|---|---|---|---|
| ThreadViews:254 | {settled} of {total} settled | hiyve.progress | Hiyve waiting / settled (meaning, loose) |
| :256 | Pay my {amount} | hiyve.card.payShare | - |
| :266-268 | Paid ✓ / Joined / Your share | hiyve.card.member.paid / .joined / .share | Hiyve member paid (loose) |
| SampleData:33, :35 | 4 seats / 3 seats · split open | hiyve.sample.seats | - |
| SampleData:12, :13, Components:140 | Sample data / Sample data · payments you send are real testnet USDC | common.sample.label / .note | - |

Everything else in `SampleData.swift` (names Tobi, Ama, Rin; messages "Rent is due on the 1st"; "Taxi from the airport"; "Sunday lunch"; "Flat 4B"; times; "Bank transfer") is sample content, not interface copy. It stays out of the canonical file. "Bank transfer" (:89) is visible in the sample wallet history, so it is a copy-lint hit until reworded.

### 2.6 Balance, receive from outside, settings: `OtherViews.swift`

| Location | Text | Key | Allowed to use chain words |
|---|---|---|---|
| :80, :84, :86, :87, :89, :110 | Wallet / Balance / Add money / Cash out / Receive / Earlier history is sample data | balance.* | no |
| :69, :70, :124, :127 | Wallet address / Copies the full address / Receive / Your wallet address | receive.outside.* | yes: "Receive from outside Hiy" |
| :133 | Testnet USDC only. Money sent here arrives in your balance. | receive.outside.note | yes |
| :149-187 | Settings, Me / Kemi (sample), Name you chose, Notifications, Permissions, Recovery, Wallet, Show sample data, Test build, Sign out | settings.* | no |
| :178 | Test build (row title) | settings.about.title | yes: "Settings > About" |
| :180, :181 | Stellar testnet. This wallet's key is ... | settings.about.body.enclave / .software | yes |
| :230, :231, :232 | Placeholder screens (Add money, Cash out, Sign out text, "This screen is part of the design and isn't connected yet.") | settings.placeholder.* | no (but :230 says USDC) |

### 2.7 iOS onboarding: `HiyOnboardingUI/OnboardingScreen.swift`, `OnboardingView.swift`

26 literals (lines 45-107, 117 and 56, 108, 116, 122, 125). They are the same flow and almost the same words as 2.1 with "Face ID" and "iPhone". They carry the same banned words ("wallet address" at :82, :85, :122). Not in the stated scope list, but B2 and B4 say one copy across platforms, and a second hand-kept copy is the DRY problem the brief is asking to remove. See QUESTIONS.

### 2.8 Not product copy, left alone

`HiyApp/Spike/*` (passkey spike screens), `HIY_*` environment names, `NSLog` lines in `MacEnvironment.swift`, accessibility strings for icons ("Decimal point", "Delete"), error strings inside `PasskeyVault`, `SecureEnclavePasskeyVault`, `SoftwarePasskeyVault` (developer-facing), the `https://rp.hiy.invalid` placeholder.

String count: see section 8.

## 3. Retired terms and banned words by layer

### 3.1 Raw text hits, all layers

Counted with these regexes, case-insensitive for `channel`, `drop`, `participant`, `perPersonAmount`, `transfer`, `hiyed`, `spray`: `split` = `\bsplits?\b|Split[A-Z]|[a-z]Split\b`, `contact` = `\bcontacts?\b(?! support)|Contact[A-Z]`, `peer` = `\bpeers?\b|Peer[A-Z]`, `table` = the word outside `CREATE/DROP/ALTER TABLE`, `drop` excludes `dropdown`, `dropFirst`, `dropLast`, `dropWhile`.

| layer | channel | table | split | drop | participant | contact | peer | perPersonAmount | transfer | hiyed | spray |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Swift source | 223 | · | 34 | 327 | · | · | · | · | 106 | · | · |
| Swift tests | 56 | · | 8 | 628 | · | · | 17 | · | 129 | · | · |
| relay source | · | 6 | 2 | 531 | · | · | · | · | 209 | · | · |
| relay tests | · | 9 | 2 | 521 | · | · | · | · | 379 | · | · |
| relay scripts | · | · | 1 | 54 | · | · | · | · | 77 | · | · |
| contracts (Rust) | · | · | · | 277 | · | · | · | · | 11 | · | · |
| contracts (json) | · | · | · | 24 | · | · | · | · | 1 | · | · |
| docs: VISION+SPEC | 3 | 4 | 21 | 24 | 26 | 2 | · | 1 | 8 | · | · |
| docs: DECISIONS | 7 | · | · | 26 | · | 1 | · | · | 24 | · | · |
| docs: other | 2 | 3 | 1 | 77 | · | · | · | · | 73 | · | · |
| **total** | 291 | 22 | 69 | 2489 | 26 | 3 | 17 | 1 | 1017 | 0 | 0 |

Noise to know about before trusting these numbers:

- **`transfer` is mostly legitimate.** It is the Stellar token `transfer` call, the `TransferIntent` signing type, and the relay's `/v1/transfers/*` plain-USDC route and `prepared_transfers` table. B2 keeps Stellar terms in the chain layer, so most of the 1017 stay. Section 3.4 separates the app-level ones.
- **`table` in relay (15) is SQL.** `sqlite_master ... type = 'table'`, comments about "the prepared-transfers table". The product noun "table" appears only in VISION and SPEC (4 hits). The lint must ignore SQL.
- **`drop` includes** the SQL `DROP TABLE` in migrations and the English verb "drop" in comments (for example "drop old" in `store.ts:140`). The product noun is the large majority.
- **`peer` (17, all tests)** is the English word in `LiveTestnetTests.swift` ("a peer standing in for another Hiy user" and the variable `peer`). No product type is called Peer.
- **`contact` (3)** is "contact" in VISION and DECISIONS. "Contact support" is a verb phrase and is excluded.
- **`participant` and `perPersonAmount` exist only in VISION and SPEC** (26 and 1). No code uses them. Phase 3 has nothing to rename for them.
- **`SplitMix64`** (a PRNG in tests) matches `Split[A-Z]`. The glossary lint needs an allow-list entry for it.

Distinct identifier names, not hits (a rename is per name): Swift 30 `channel*` (incl. 8 test names), 5 `Split*`/`split*` (excluding `SplitMix64`), 62 `drop*`/`Drop*`, 49 `transfer*`. Relay TS 60 `drop*`, 29 `transfer*`. Rust 48 `drop*`, 4 `transfer*`.

### 3.2 UI strings: B6 banned words and glossary conflicts

Visible text only, interpolations removed. **28 hits** on the B6 list in 20 strings:

| Word | Hits | Where |
|---|---:|---|
| channel | 15 | MenuBarController:239,240,244,275; AppModel:492; SampleData:31,37,39; OtherViews:29; RootViews:121,137,146,147,209; ThreadViews:17 |
| wallet address | 6 | MacOnboardingScreen:93; OtherViews:69,127; OnboardingScreen:82,85; OnboardingView:122 |
| Stellar | 3 | OtherViews:180,181; SendViews:73 |
| USDC | 3 | SampleData:13; OtherViews:133,230 |
| transfer | 1 | SampleData:89 ("Bank transfer") |
| table, recipient, blockchain, smart account, transaction, hiyed, hive, drop, spray | 0 | - |

Of the 28, 4 sit on screens B6 allows (OtherViews:127 and :133 Receive from outside Hiy, :180 and :181 Settings > About). 24 are outside the allowed screens.

Glossary conflicts that are not on the B6 list (`GLOSSARY.md` says the UI never says "wallet", "split" or "group" as product nouns): `wallet` 44 strings, `split` 2, `group` 3 (SendViews:16,18,53), `host` 2, `seats` 2.

### 3.3 Other layers

| Layer | What exists |
|---|---|
| Swift identifiers | `Channel`, `Channel.Kind`, `ChannelsSidebar`, `ChannelRow`, `ChannelListScreen`, `ChannelHeader`, `ChannelView`, `selectedChannelID`, `showsChannels`, `hostedChannels`, `hostedChannelLimit`, `paymentChannels`, `model.channels`; `SampleData.Split`, `SplitShare`, `SplitCardView`, `model.split`; `DropID`, `DropState`, `DropRecord`, `DropView`, `DropOp`, `DropAttestation`, `PaymentCard.dropID`, `RelayClient+Drops` (`createDrop`, `getDrop`, `listDrops`, `settleDrop`) |
| API paths (relay) | `POST /v1/drops/prepare`, `/submit`, `/claim`, `/refund`; `GET /v1/drops/prepared/:preparedId`, `/v1/drops/:dropId`, `/v1/drops?account=`; `POST /v1/transfers/prepare`, `/submit`; `GET /v1/transfers/:preparedId` (the last three: app-level or chain layer? see QUESTIONS). `/v1/phone/*`, `/v1/accounts/*` are not retired. |
| API fields | `dropId`, `drops`, `dropCallResponse`, `SponsoredKind` values |
| DB (relay SQLite, schema v3) | tables `drops`, `drop_calls`, `prepared_transfers`; columns `drops.drop_id`, `phone_codes.drop_id`, `sponsored_txs.drop_id`; indexes `drops_sender`, `drops_recipient`, `drops_open_expiry`, `phone_codes_drop`; `prepared_transfers.kind DEFAULT 'transfer'`; state `claimed` already matches the glossary |
| Contract (escrow, deployed) | functions `create_drop`, `claim`, `decline`, `refund`, `get_drop`; types `Drop`, `DropState`; events `drop_created`, `drop_claimed`, `drop_declined`, `drop_refunded`; error names with `Drop`; 20 snapshot files named `*drop*` under `escrow/test_snapshots/test/` |
| File names | `RelayClient+Drops.swift`, `DropID.swift`, `DropIDAndIntentTests.swift`, `RelayClientDropsTests.swift`, `TransferIntent.swift` and `TransferIntentTests.swift` (chain layer), `relay/src/server/drops.ts`, `drops.http.test.ts`, `transfers.ts`, `transfer.ts`, `transfers.http.test.ts`, `transfers.strikes.http.test.ts`, `docs/relay-v2-drops.md`, `docs/vectors/relay-v2/drops-list.json` |
| Tests | 656 `drop` and 56 `channel` hits in Swift tests, 521 `drop` in relay tests, 8 test method names containing `Channel` |
| Docs | VISION and SPEC: channel 3, table 4, split 21, drop 24, participant 26, contact 2, perPersonAmount 1. DECISIONS and other docs: drop 103, channel 9 (mostly historical decision text). |

### 3.4 `transfer`: which are app-level

App-level (rename candidates, B2 "app-level Transfer to Hiy"): the relay's `/v1/transfers/*` routes, `prepared_transfers`, `TransferStatus`, `SubmittedTransfer`, `RelayerClient.submitTransfer`-style names, the comment and test names that say "transfer" for "a payment". Chain layer (stay): the SAC `transfer` call, `TransferIntent`, `InvocationGuard` checks, `auth entry`, tests of those. Phase 3 must classify each hit by reading it; a script cannot. The share that is chain layer is **not measured yet** (UNVERIFIED).

## 4. Strings copied from or imitating Hoy

**UNVERIFIED.** The repo contains no copy of Hoy's strings, no document that says which Hiy strings came from Hoy, and no mention of Hoy in code or docs (searched `\bhoy\b`, case-insensitive: 0 hits outside the earlier chat). What the earlier sessions took from the reference app was measured geometry (dropdown width and the open and close animation); D-044 records it as "the reference app" and does not name Hoy, so that it is Hoy is also from the chat only. The list below is the interface vocabulary that follows Hoy's channel model and is not in Hiy's own design frames or deck. It is inferred, not confirmed:

| Location | Text |
|---|---|
| RootViews:121, :125, :137, :138, :146 | Channels, Hosting {n} of {limit}, Host a channel, Invite people with a link., No channels yet. |
| MenuBarController:239-244, :275 | New channel…, More channels (the M1 menu), badge "{n} of {limit}" |
| ThreadViews:17, :35, :42, :293 | All channels, 2 pinned, Collapse to the menu bar / Expand to a window, Note to self... / Note to {title}... |
| Model: `Channel`, `Channel.Kind { person, group }` | The chat-thread model: a list of channels, each a thread, with a per-user "hosted channels" limit (`hostedChannels`, `hostedChannelLimit`, sample values) |
| `SampleData.swift` | "Personal channel", "4 seats", "3 seats · split open" |

The Hiy design frames (`Hiy-design-assets`, untracked) are the user's own canvas and are not Hoy. Please confirm or correct this list (QUESTIONS).

## 5. Deck sections: existing screen or pending build

| Deck section | Line | Screen today | Status |
|---|---|---|---|
| Onboarding Welcome | title, body, cta | `MacOnboardingScreen.welcome` | **wire** |
| Onboarding Name | title, cta, skip | `.name` screen, `OnboardingFlowView:88-98` | **wire** (pre-fill rule: see QUESTIONS) |
| Onboarding Tag | title, body, cta, taken | none | pending build |
| Onboarding Ready | title `{name}`, body | none. The O5 "Your wallet is ready" interstitial exists but comes before the name step and has no tag | pending build; O5 gets glossary-clean text under a non-deck key |
| Home | empty, hiy, hiyve, share | popover home and sidebar exist, but the home is a channel list, not a hiy feed with a tag | **hiy** and **hiyve** wire by meaning; **empty** and **share** pending (need a tag) |
| Hiy sending | search | `SendViews:16` | wire |
| | amount title `Hiy {name}` | `SendViews:124` | wire |
| | note `What's it for?` | `SendViews:156` | wire (same text) |
| | voice `Hold to add a voice note` | none (voice note icons are inert) | pending build |
| | confirm title `Hiy {name} {amount}?` | review screen `SendViews:172` | wire |
| | confirm new face | none (no saved-face history) | pending build |
| | confirm cta `Hiy with Touch ID` | `SendViews:188` | wire |
| | success `You hiy'd {name} {amount}` | `SendViews:219-222` | wire |
| | success voice | none | pending build |
| | failed | `SendViews:236-237`, card `ThreadViews:183` | wire |
| Hiy receiving | title `{name} hiy'd you {amount}` | card header `ThreadViews:160` | wire |
| | voice `{name} left you a voice note` | none | pending build |
| | cta `Hiy back` | none | pending build |
| Claim | pending | `ThreadViews:208` (waiting card) | wire; applies to a phone recipient only |
| | refunded | `ThreadViews:214` | wire |
| Hiyve | create title, purpose, total, members, cta, invite | none | pending build |
| | each, waiting, member paid, buzz, settled title and body | the sample hiyve card (`SplitCardView`) shows per-member state and "{x} of {y} settled" | pending build (no live hiyve); a loose match is noted in the plan |
| Shared errors | generic | `MacOnboardingScreen:51` and the send failure sentences | wire |
| | syncing | `.waitingForICloud(stalled)` | wire |
| | safety stop | `.fatalAddressMismatch` | wire |
| | cancelled: no message | passkey cancel path | check in Phase 2 |
| Web join page | join title, subtitle, cta, new, paying, done, footer | none; the Vercel folder holds only the AASA file and a one-line page | pending build, store only |

Deck lines: Onboarding 12 (Welcome 3, Name 3, Tag 4, Ready 2), Home 4, Hiy sending 10, Hiy receiving 3, Claim 2, Hiyve 12, Shared errors 3 (plus the "cancelled: no message" rule, which is behaviour, not a line), Web 7. Total **53 lines**. Pending build: Tag 4, Ready 2, Home 2 (empty, share), Sending 3 (voice, new face, success voice), Receiving 2 (voice, Hiy back), Hiyve 12, Web 7 = **32**. Wired or matched by meaning: **21**.

## 6. Plan

### 6.1 Where the canonical copy lives

`/shared/copy/en.json`, a flat object of `"feature.screen.element": "text"`. The repo has no central copy location, so this is the "create" branch of B4. It sits next to nothing today, which is intended: the future web app reads the same file.

Swift reads a bundled copy of it. This reuses the exact pattern of `testnet.json` and `colors.json`:

- `HiyCore/Resources/en.json` (a `.copy` resource in `Package.swift`), loaded by a small `Copy` type in `HiyCore` (`Copy.text("hiy.send.confirm.cta")`, `Copy.text("hiy.send.success.title", ["name": ..., "amount": ...])`). `HiyMacUI` and `HiyOnboardingUI` both depend on `HiyCore`, so both platforms use one accessor and one bundled file.
- A byte-equality test (`CopySyncTests`, same shape as `NetworkConfigTests`/`ThemeTests`) fails if `HiyCore/Resources/en.json` differs from `/shared/copy/en.json`. This is lint (d).
- Pending lines live in the same file under keys flagged by a sibling file, `/shared/copy/pending.json`, a list of keys whose screens do not exist. Keeping the status out of `en.json` leaves `en.json` as exactly the strings a screen reads, which keeps the sync check and the web reader trivial. (Alternative: a `status` field per entry. Rejected: every reader then has to unwrap it.)
- `{biometric}` is the one placeholder that is not data: Mac resolves it to "Touch ID" (B10), iOS to "Face ID", the web app (later) to "Face ID" or "fingerprint". Mac output is tested to equal the deck text exactly.

### 6.2 Keys

No convention exists, so B5's fallback applies: `feature.screen.element` keys and `FeatureScreenView` views. Features: `onboarding`, `home`, `menu`, `hiy` (`hiy.send.*`, `hiy.receive.*`), `claim`, `hiyve`, `balance`, `settings`, `receive.outside`, `error` (shared, no screen), `common`, `web.join`. Section 2 gives the key for every string.

- **Kept:** none by name (no keys exist). The text of Name, Reason, Next, Retry and similar lines is unchanged, only moved behind a key.
- **Renamed:** not applicable.
- **Added:** about 190 keys (estimate, section 8), of which 53 are deck lines and 32 of those are pending.
- **Views:** existing views are named for the thing (`SendViews.swift`, `ThreadViews.swift`, `PaymentCardView`). Renaming views to `FeatureScreenView` is only done where the name contains a retired term (`ChannelsSidebar`, `ChannelRow`, `ChannelListScreen`, `SplitCardView`).

### 6.3 Wiring order

1. Phase 2 puts all 53 deck lines and every other kept string into `en.json`, adds `Copy`, replaces literals with `Copy.text(...)` screen by screen, and updates the tests that assert text.
2. Strings with no deck line but with a retired or banned word get replacement text in the glossary's words (list in 6.4). Each is a proposed wording and goes under QUESTIONS for sign-off. They are not invented behaviour.
3. Phase 4 adds the lints. Implementation: the sync check as an XCTest (Swift pattern, runs in `swift test`); the four scanning lints (copy, glossary, key-screen, spray) as `node:test` files under `shared/copy/` so one implementation covers Swift, TypeScript, Rust and Markdown, run by a new `npm run test:copy` and included in the relay `npm test` glob. This avoids writing the same scanner twice, and uses neither a new framework nor a new tool.

### 6.4 Strings with no deck line that need new wording (proposed, needs sign-off)

| Today | Proposed |
|---|---|
| "Channels" (list title) | "Hiys" |
| "No channels yet." | "No hiys yet." (Home empty without a tag) |
| "Host a channel" / "Invite people with a link." | "Start a hiyve" (deck) / drop the second line |
| "New channel…", "More channels" (menu) | "Start a hiyve…", "More" |
| "All channels" | "All hiys" |
| "Note to self..." / "Note to {title}..." | unchanged (no banned word) |
| "Your wallet is ready" / "$0.00 · ready to receive" | "Your Hiy is ready" / "$0.00 · ready to receive" |
| "Create my wallet" | "Get Hiy" (deck) |
| "Your wallet address" / "Wallet address" (Receive) | unchanged; allowed on "Receive from outside Hiy" |
| "Not enough money in your wallet." and other `wallet` sentences (44) | "your Hiy" (glossary: UI says "your Hiy") |
| "Search people and groups" | "@tag, name or phone" (deck) |
| "Bank transfer" (sample row) | "Added from bank" |
| "Sample data · ... real testnet USDC" | "Sample data · hiys you send are real, on the test network" |
| "That isn't a Stellar address." | "That isn't a valid address." |
| "3 seats · split open" / "Split · $36 of $120" | "3 members · open" / "Hiyve · $36 of $120" |

### 6.5 Phase 3 sizing (so the work can be planned, not so it can be started)

- Swift: rename `Channel`, `Split*` and the 62 `drop*` names. `Channel` has no one-word glossary equivalent: one-to-one threads are a face and group threads are a hiyve. See QUESTIONS.
- Relay: `/v1/drops/*` to `/v1/claims/*`, DB `drops`/`drop_calls`, columns `drop_id`, `SponsoredKind`, docs and tests. A `v3 to v4` migration in the existing `MIGRATE_V*` style, with a test that builds a v3 database in every state, migrates it, and checks every row. The existing `store.test.ts` already does this for v1 and v2, so the pattern is in place.
- Escrow contract: the installed CLI (30.0.1) rebuilds the deployed escrow wasm byte-for-byte (hash `02492fb6…de88f` reproduced from a clean build, section 7). So the rename and redeploy are possible. The existing contract `CB3ZG6XB…TULFO` would be retired and a new ID recorded.

## 7. Prerequisites and baselines recorded before any edit

| Item | Result |
|---|---|
| Disk free | 12 GB at start (the .build cache had not been deleted yet), 17 GB after deleting `HiyKit/.build`, Xcode DerivedData contents, `ddmac`, and `contracts/target` |
| `stellar --version` | `stellar 30.0.1 (f2a7b74…)`, `stellar-xdr 30.0.0`. The repo needs 25.2.0 or newer. The earlier report that said "I lack 25.2+" was wrong. |
| Rebuild reproducible | `stellar contract build --package hiy-escrow` in a clean scratch target produced hash `02492fb60f24fdc67cf0b179e98e01227c94c9cd4113a5bb00ffb54f6e4de88f`, 10121 bytes: identical to the deployed hash |
| Wasm backup | 4 files in `contracts/deployments/wasm/<sha256>.wasm`, each hash and byte length equal to `testnet.json` (webauthnVerifier `2346d486…`, accountFactory `6d62cd51…`, smartAccount `4eb1b3af…`, escrow `02492fb6…`). Committed in `0697843`. |
| `swift test` (HiyKit) | 720 tests, 718 passed, 2 skipped (live-testnet only), 0 failed |
| `npm test` (relay) | 375 passed, 0 failed |
| `scripts/test.sh` (contracts) | 97 passed, 0 failed (factory 12, escrow 79, smart-account 2, verifier 4) |
| Total before | 720 Swift (718 passed, 2 skipped) + 375 relay + 97 contracts = **1192 tests**, 1190 passed, 2 skipped, 0 failed |

## 8. String and key counts

- **String literals** in the 19 Swift UI-facing files (`HiyMacUI`, `HiyOnboardingUI`), excluding `SampleData.swift`, log lines, identifiers and ids: **349 literals, 240 distinct**. This is an upper bound: it still counts a few format strings such as `"To \(name)"` and amount formats as copy.
- By file: OtherViews 47, MacOnboardingScreen 45, SendViews 43, ThreadViews 41, OnboardingScreen (iOS) 38, AppModel 37, RootViews 26, SendService 15, MenuBarController 14, RelayPaymentsRepository 11, OnboardingFlowView 6, OnboardingView (iOS) 6, DayLabel 5, AmountEntry 4, Components 4, others 6.
- **Keys to be created:** about 190 is an estimate. The exact number is set in Phase 2 and reported there.
- **Deck lines:** 53, of which 32 are pending build (section 5).

## QUESTIONS (raised by discovery; each has a default so work continues)

1. **Name pre-fill versus D-045.** The deck says the Mac account name "may pre-fill; never used unseen". D-045 auto-submits the Mac account name after the "wallet ready" screen. Default: keep D-045 as built (smallest diff, no behaviour change in a copy task), wire the Name text only. Flip is a small change in `AppModel` plus its tests.
2. **Home is a different screen in the deck.** The deck Home is a hiy feed with a tag, "Hiy", "Start a hiyve" and "Share my tag". The Mac app's Home is a channel list in a chat layout. Default: wire "Hiy" and "Start a hiyve" onto the existing buttons, keep the channel-list layout, and mark "empty" and "Share my tag" pending (they need a tag).
3. **`Channel` has no single glossary word.** It covers one-to-one threads (a face) and groups (a hiyve). Default: rename the type to `Hiyve`-free names by kind: `Channel.Kind.person` becomes a `face`, `.group` a `hiyve`, and the shared row type is renamed `Thread` (an existing neutral word, `ThreadViews` already exists). Needs your OK because B3/Phase 3 says `Channel to Hiyve`.
4. **`claim` in the glossary versus the escrow.** The glossary says claim is "a hiy held for someone not on Hiy". In this repo the escrow also holds hiys sent to people who are on Hiy, who accept or decline (D-041). Default: rename every `drop` to `claim`, and read "claim" as "a hiy held in escrow until accepted, declined, claimed with a phone code, or refunded". The deck's Claim lines are used only for phone recipients.
5. **`/v1/transfers/*`.** Is it app-level (rename to `/v1/hiys/*`) or chain layer (keep)? Default: rename the routes and table to `hiys`/`prepared_hiys`, keep `TransferIntent` and every Stellar `transfer` call. Reason: B2 says app-level transfer becomes hiy.
6. **iOS onboarding.** Wire it to the same keys with `{biometric}` = "Face ID", or leave it for a later iOS session? Default: wire it (same flow, same words, removes a duplicate copy).
7. **Hoy-derived list in section 4 is inferred.** Please confirm or correct it.
8. **Wording in 6.4** needs sign-off before it ships. None is deck text.
9. **No SMS provider, so no SMS text.** The deck has no line for the phone code message. Not written.
10. **"Your money hasn't moved."** The deck's failed-send line is a promise. For a send that failed after submission it may not be true while the relay result is still unknown. Default: use the line only for failures that happen before submit (signing, offline, rejected, simulation); keep a plain "not sure yet" wording for an unknown outcome.
