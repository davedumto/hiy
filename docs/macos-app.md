# Hiy for the Mac (menu bar)

A menu bar app: `LSUIElement`, no Dock icon, no window at launch. The status item opens a 400 x 652 popover; its expand control opens an 860 x 752 window and the collapse control closes it again. The popover and the window are two views of one `AppModel`, so a draft or a payment in flight survives either.

Target `HiyMac` in `ios/HiyApp.xcodeproj` (bundle id `app.hiy.mac`, macOS 14, ad-hoc signed, sandbox + outgoing network). UI and logic live in the SwiftPM module `HiyMacUI`; the target holds only `HiyMacApp.swift` and `MacEnvironment.swift`.

## What is real and what is sample (D-034, D-035)

| Real, on testnet | Local sample data, labelled "Sample data" |
|---|---|
| Wallet creation (onboarding machine, local C-address derivation) | Channels, threads, voice notes, pins |
| Balance (Soroban RPC `getLedgerEntries`, `USDCBalanceReader`) | Contacts, groups, split bills ("Pay my share" settles the sample bill only) |
| Receive: full address and copy | Add money, Cash out, Recovery, Notifications, Permissions |
| Send: deploy if needed, prepare, sign locally, submit, confirm (`RelaySendService`) | Incoming card Accept / Decline |

The passkey is a software P-256 key in this app's container (`SoftwarePasskeyVault`, mode 0600). It is not Touch ID. The platform passkey code compiles for macOS and is wired in `MacEnvironment` behind `rpID`, which is `nil` until RP_ID exists. Real Touch ID sign-in on the Mac is **UNVERIFIED**.

## Run it

```bash
# 1. the relay, in dev mode (no App Attest on a Mac)
cd relay && HIY_DEV_SKIP_ATTEST=true npm run start

# 2. the app: open ios/HiyApp.xcodeproj, scheme HiyMac, My Mac, Run
#    (HIY_RELAY_URL or the HIYRelayURL default overrides http://127.0.0.1:8787)

# 3. money for a new wallet: copy the address from Receive, then
cd relay && npm run fund:wallet -- <C... address> 25
```

Tests: `cd ios/Packages/HiyKit && swift test`. The live money path (`LiveTestnetTests`) runs when `HIY_LIVE_RELAY=http://127.0.0.1:8787` is set and the relay above is running.

Snapshots for comparing with the design frames: `HIY_SNAPSHOT_DIR=<dir> swift test --filter SnapshotTests`.
