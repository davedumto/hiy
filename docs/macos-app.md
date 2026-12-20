# Hiy for the Mac (menu bar)

Updated 19 Dec 2026: Hiy for Mac is one of two surfaces (D-065); the other is the web app. See PLATFORMS.md. Distributed through GitHub Releases, not notarized ("Open Anyway" on first launch).

A menu bar app: `LSUIElement`, no Dock icon, no window at launch. The status item opens a 400 x 652 popover; its expand control opens an 860 x 752 window and the collapse control closes it again. The popover and the window are two views of one `AppModel`, so a draft or a payment in flight survives either.

Target `HiyMac` in `ios/HiyApp.xcodeproj` (bundle id `app.hiy.mac`, macOS 14, ad-hoc signed, sandbox + outgoing network). UI and logic live in the SwiftPM module `HiyMacUI`; the target holds only `HiyMacApp.swift` and `MacEnvironment.swift`.

## What is real and what is sample (D-034, D-047)

| Real, on testnet | Local sample data, labelled "Sample data" |
|---|---|
| Wallet creation (onboarding machine, local C-address derivation) | Hiyves, threads, voice notes, pins |
| Balance (Soroban RPC `getLedgerEntries`, `USDCBalanceReader`) | Faces, hiyves, hiyve bills ("Pay my share" settles the sample bill only) |
| Receive: full address and copy | Add money, Cash out, Recovery, Notifications, Permissions |
| Send: deploy if needed, prepare, sign locally, submit, confirm (`RelaySendService`) | Incoming card Accept / Decline |

The wallet key of a new wallet is a P-256 key made inside the Secure Enclave and unlocked by Touch ID (D-047, D-066). It stays on this Mac: no iCloud sync, no restore on a new Mac. A wallet made earlier keeps its software key (`SoftwarePasskeyVault`, mode 0600, in this app's container). A real Touch ID signature through the whole app was verified on testnet on 2026-12-19 (D-047). The platform (iCloud) passkey path stays off (`rpID` is `nil`): it would need the paid Apple Developer Program.

## Run it

```bash
# 1. the relay, in dev mode (no App Attest on a Mac)
cd relay && NODE_ENV=development HIY_NETWORK=testnet npm run start

# 2. the app: open ios/HiyApp.xcodeproj, scheme HiyMac, My Mac, Run
#    (HIY_RELAY_URL or the HIYRelayURL default overrides http://127.0.0.1:8787)

# 3. money for a new wallet: copy the address from Receive, then
cd relay && npm run fund:wallet -- <C... address> 25
```

Tests: `cd ios/Packages/HiyKit && swift test`. The live money path (`LiveTestnetTests`) runs when `HIY_LIVE_RELAY=http://127.0.0.1:8787` is set and the relay above is running.

Snapshots for comparing with the design frames: `HIY_SNAPSHOT_DIR=<dir> swift test --filter SnapshotTests`.
