# Hiy glossary

The words of the product, and the names they have in code, the API, the database and the contract. This file is the source of truth (D-049). When a document, a screen, a function or a table disagrees with it, this file wins. [VISION](Hiy_Product_Vision.md) and [SPEC](Hiy_Technical_Specification.md) are frozen and still use older words; each opens with one line saying how to read them.

How the words are used on screen is in `shared/copy/en.json` (D-051). Words that are banned on screen are in D-053. The checks that keep all of this true are in `shared/copy/` (`npm run test:copy`).

## Product terms

| Term | Means | Replaces | Code name | API / DB name | Contract name |
|---|---|---|---|---|---|
| **hiy** | The verb (hiy, hiys, hiying, hiy'd; never "hiyed") and the noun ("a hiy"): money moving from one person to another. | transfer, payment, drop (in the app-level sense) | `Hiy` in `PreparedHiy`, `SubmittedHiy`, `HiyStatus`, `HiyService`, `HiyRecord`, `HiyState`, `prepareHiy`, `submitHiy` | `POST /v1/hiys/prepare`, `POST /v1/hiys/submit`, `GET /v1/hiys/:preparedId`; table `prepared_hiys`; prepared kind `hiy` | none: a plain hiy is a USDC `transfer` on chain |
| **hiyve** | A shared space with at least one other person (two is allowed): friends paying a bill together, or two people with an ongoing tab. A hiyve has an organizer, members, and when it holds a bill, a total and a share each (D-074). | split, channel, table, group | `Hiyve`, `HiyveShare`, `HiyveCardView`, `Conversation.Kind.hiyve` (build of create and live screens is pending) | not built | none |
| **bill** | An amount split among a hiyve's members. | split | `HiyveBill` (not built yet) | not built | none |
| **ask** | A request for money, as a noun ("an ask") and a verb ("ask Tobi"). It is an off-chain relay record that is open, paid, declined or cancelled. Paying an ask is a hiy that carries the ask's id (D-077). The word "request" is never used on screen. | request | `Ask`, `AskCard` (not built yet) | not built | none |
| **member** | A person in a hiyve. | participant | `HiyveMember` (not built yet) | not built | none |
| **share** | What one member owes in a hiyve. | perPersonAmount | `share`, `HiyveShare` | not built | none |
| **settled** | A hiyve where every share is in. On screen the word is "Sweet". | complete, finished | `settled` | not built | none |
| **face** | A person you hiy: someone in your circle. | contact, peer | `Person` (a face's data), `Conversation.Kind.face`, `face` in tests | none | none |
| **tag** | The `@name` a person is found by. Reserved with "reserve" in code and API; the button says "Get @{tag}". | handle, username | `tag` (reservation is pending build) | not built | none |
| **claim** | A hiy that is held for someone until they take it or it goes back. The money sits in the escrow for 24 hours. Only a hiy to a phone number not on Hiy is a claim: it waits for them to join and accept. A hiy to a Hiy user is one direct transfer with nothing to accept (D-063). | drop (the escrow sense) | `Claim`, `ClaimID`, `ClaimRecord`, `ClaimState`, `ClaimService`, `EscrowIntent.accept` | `/v1/claims/prepare`, `/submit`, `/accept`, `/refund`, `GET /v1/claims/prepared/:preparedId`, `GET /v1/claims/:claimId`, `GET /v1/claims`; tables `claims`, `claim_calls`; column `claim_id` in `claims`, `phone_codes`, `sponsored_txs` | `create_claim`, `accept`, `decline`, `refund`, `get_claim`; type `Claim`, `ClaimState` (`Open`, `Accepted`, `Declined`, `Refunded`); events `claim_created`, `claim_accepted`, `claim_declined`, `claim_refunded`; errors `ClaimExists`, `NoSuchClaim` |
| **voice note** | A short recording sent with a hiy. | audio, memo | `voice note` (sample only; recording is pending build) | not built | none |
| **wallet** | Code and docs only. On screen it is "your Hiy". | wallet (UI) | `WalletDescriptor`, `walletHistory`, `WalletEntry` | none | none |
| **Hiylife** | Marketing voice. Only on onboarding, celebrations and footers (D-055). | none | `onboarding.ready.title` | none | none |
| **spray** | Reserved. Never used on screen, in code or in the API (D-054). This file is the only place the word appears. | none | none | none | none |

Conversation list rows are `Conversation` (a face or a hiyve), `conversationID`, `ConversationView`, `ConversationListScreen`, `ConversationRow`. They replace the old `Channel` family.

## Platform and wallet key terms (D-065, D-066)

Docs and code only. On screen the Mac says "Touch ID" and the web says "Face ID" or "fingerprint" (D-057). The platform document is [PLATFORMS](PLATFORMS.md).

| Term | Means | Do not confuse with |
|---|---|---|
| **Hiy for Mac** | The native macOS app: a menu bar popover and an expandable window. Distributed through GitHub Releases, not notarized. | The Hiy web app. Not an iOS app: there is none. |
| **Hiy web** | The web app in a browser, installable as a PWA. How iPhone, Android and non-Mac computers use Hiy. Planned, not built. | A native app. |
| **passkey** | The wallet key of Hiy web: a WebAuthn credential kept by the browser's provider (iCloud Keychain on iPhone, Google Password Manager on Android) and bound to the relying party domain (`hiy-passkey.vercel.app` on testnet). It syncs. | The Mac key. |
| **Touch ID key** | The wallet key of Hiy for Mac: a P-256 key made inside the Secure Enclave and unlocked by Touch ID (Mac password as the fallback). It is device-bound: no sync, no restore. Code names: `EnclavePasskeySigner`, `SecureEnclavePasskeyVault`. | A passkey. It is not a WebAuthn credential and has no relying party. |
| **wallet key** | Either of the two above. Both sign the same format for the same smart-account contracts. | |

## Terms that stay because they belong to the chain layer

These are Stellar and Soroban words. They stay in the chain layer (D-049) and never show on screen (D-053).

`transfer` (the USDC token function, `TransferIntent`, `TransferParams`, `fundingTransfer`, `transferArgs`), `account`, `contract`, `address`, `escrow`, `attestation`, `sponsored`, `refund` (the contract function and `POST /v1/claims/refund`), `USDC`, `smart account`, `factory`, `verifier`, `channel accounts` (a Stellar throughput idea named once in `docs/relay-v1.md`).

`payment` no longer survives in app code: the `Payment*` types became `Hiy*` types (D-061). It stays only in the chain layer and in old documents.

## Retired terms

Never use these for a product concept. The glossary lint (`shared/copy/lint-lib.mjs`, run by `npm run test:copy` in `relay/`) fails on them in identifiers, paths, events, database names and screen text.

| Retired | Use instead | Notes |
|---|---|---|
| drop (as a noun for a held hiy) | claim | Allowed on screen only in Details, "Receive from outside Hiy" and Settings > About. Swift `drop`, `dropFirst`, `dropLast`, `dropWhile`, SQL `DROP` and "dropdown" are not the product word. |
| split | hiyve | `SplitMix64` and Swift `String.split` are not the product word. |
| channel | hiyve for a group, face for a person, `Conversation` for the list row | `channel accounts` in the relay doc is a Stellar idea. |
| table (a hiyve) | hiyve | Banned on screen by the copy lint. In code the word "table" is SQL and is not checked. |
| group (a hiyve) | hiyve | SwiftUI `Group` and `GroupedList` are layout, not the product word. |
| participant | member (`HiyveMember`) | |
| perPersonAmount | share | |
| contact, peer (a person) | face | "Contact support" is a verb phrase and stays. |
| app-level transfer | hiy | The Stellar `transfer` call stays. |
| payment (on screen) | hiy | |
| wallet (on screen) | "your Hiy" | |
| hiyed | hiy'd | |
| hive | hiyve | |
| recipient, wallet address, blockchain, Stellar, USDC, smart account, transaction (on screen) | see D-053 | Allowed in Details, "Receive from outside Hiy" and Settings > About. |
| anything copied from the reference app's words | see `docs/copy/discovery.md` section 4 | That list is inferred (UNVERIFIED). |

## Names that changed in this rename (D-058)

| Layer | Before | After |
|---|---|---|
| API | `/v1/drops/prepare`, `/submit`, `/claim`, `/refund`, `/prepared/:id`, `/:dropId`, `/v1/drops` | `/v1/claims/...` (same sub-paths) |
| API | `/v1/transfers/prepare`, `/submit`, `/:preparedId` | `/v1/hiys/prepare`, `/submit`, `/:preparedId` |
| JSON field | `dropId` | `claimId` |
| DB (schema v3 to v4) | `drops`, `drop_calls`, `drop_id`, `prepared_transfers`, prepared kinds `transfer` and `drop-*`, sponsored kind `transfer` | `claims`, `claim_calls`, `claim_id`, `prepared_hiys`, kinds `hiy` and `claim-*`, sponsored kind `hiy` |
| Contract | `create_drop`, `get_drop`, `Drop`, `DropState`, `drop_*` events, `DropExists`, `NoSuchDrop`, `drop_id` | `create_claim`, `get_claim`, `Claim`, `ClaimState`, `claim_*` events, `ClaimExists`, `NoSuchClaim`, `claim_id` |
| Swift | `DropID`, `RelayClient+Drops`, `PreparedTransfer`, `SubmittedTransfer`, `TransferStatus`, `Channel*`, `Split*` | `ClaimID`, `RelayClient+Claims`, `PreparedHiy`, `SubmittedHiy`, `HiyStatus`, `Conversation*`, `Hiyve*` |

The attestation domain separator `hiy-escrow-v1` is unchanged on purpose, so the attester key and the byte layout of the signed message are the same. The old escrow `CB3ZG6XBUGLED4CFVEQAHE7I4CT7CNSI2VKZRADMBJXQHSKIEUQTULFO` is retired; the live one is in `contracts/deployments/testnet.json`.
