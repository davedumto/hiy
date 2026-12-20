# Upgrade safety: will a new version open the old version's wallet?

Written 2026-12-20, on macOS 27.3 (Darwin 27.3.0), this Mac. If an update could not open the wallet key, the money in that wallet would be gone for good (D-019, no recovery). So this is checked before every release.

## Where everything lives

| What | Where | Bound to the app's identity? |
|---|---|---|
| Wallet key | A Secure Enclave key made by CryptoKit (`SecureEnclave.P256.Signing.PrivateKey`, access control: user presence). Only a wrapped blob is kept, as `secure-enclave-passkey.json` in the app's container. The key itself never leaves the chip. | **No.** See the probe below: processes with a different signing identifier and a different build hash loaded the same key from the blob. Signing still needs Touch ID. |
| Wallet descriptor (address, public key, network) | `wallet-descriptor.json`, plain file in the container (`FileDescriptorStore`) | Only through the container (next row) |
| The container | `~/Library/Containers/app.hiy.mac/Data/Library/Application Support/hiy/` (descriptor, key blob, faces, notes) and `.../Preferences/app.hiy.mac.plist` (reserved tag, tag step done) | **Yes**, by the container's owner record, below |
| Tag | The relay holds it. The Mac also keeps it in preferences (`rememberedTag.<address>`) so a relay that lost it can be told again. | No |
| History | The relay lists hiys and asks by wallet address; local notes in the container only add names | No (relay), container (notes) |
| Keychain | Not used on the Mac. (`KeychainDescriptorStore` is for the old iOS app.) | n/a |

## What macOS checks

Reading the container is guarded by `containermanagerd`. Its record for this container is `~/Library/Containers/app.hiy.mac/.com.apple.containermanagerd.metadata.plist`, key `MCMMetadataInfo.Owners`:

    [{"signingIdentifier":"app.hiy.mac","validationCategory":"none"},
     {"signingIdentifier":"app.hiy.mac","validationCategory":"development","teamIdentifier":"Y4W9MM8549"}]

An owner is the signing identifier plus a validation category. For an ad hoc signed app the category is `none`, and the team is empty: **the identifier `app.hiy.mac` is the whole identity**. The build hash is not part of it.

The build hash does change. An ad hoc signed build's designated requirement is its own hash, for example v0.1.0 `cdhash H"e7a8565c…"` and v0.1.1 `cdhash H"14472b3d…"`. Nothing the app uses is tied to that requirement (no keychain items, no access groups, no team), which is why it does not matter. If anything ever were (a keychain item, an access group), the answer would change, so the check in `ops/release/check-identity.sh` also compares the entitlements.

## Evidence (this Mac, 2026-12-20)

1. **Probe**: a small program loaded the wallet's key blob and compared the public key with the descriptor's. Run as ad hoc with identifier `app.hiy.mac` (new build hash): loaded, same key. Run as ad hoc with another identifier: loaded, same key. (Loading needs no Touch ID; signing does and is covered by step 3.)
2. **Upgrade run on the real wallet and container**: the live container (wallet `CDRSFL…6VJL`, tag `dumto`, history) was first written by development-signed debug builds. I backed it up, then opened it with the published v0.1.0 (ad hoc, hash `e7a8565c…`) and then with the published v0.1.1 (ad hoc, hash `14472b3d…`). Each time: no sandbox or container denial in the system log; the app opened the container; the relay saw `POST /v1/accounts/deploy` and then polling for the same wallet address; the relay still shows tag `dumto` and a balance of 29 USDC; the descriptor, key file and faces file are byte-identical to the backup (SHA-256 compared); the owner record did not change.
3. **Touch ID signing from a newer build**: see the release record at the bottom; it needs a person at the sensor.

What this does not show: a wallet first created by an ad hoc build and then opened by another ad hoc build on a Mac that never ran a development build (every owner record there has only the `none` category). The logic above says it is the same case, the `none` owner is the one that matched in step 2, but it was not run on such a Mac. A second Mac is the place to run it (`docs/second-mac-test.md`, section on upgrading).

## The rule for releases

- Every release keeps the same signing identifier (`app.hiy.mac`), the same ad hoc signing, no team, and no new entitlement that names data (keychain or application groups). `ops/release/build-mac.sh` runs `check-identity.sh` against `ops/release/identity-baseline.txt` and stops if they differ.
- A change to the baseline needs the upgrade test below first, and goes in the same commit as the change that needs it.
- Do not switch to a self-signed or Developer ID certificate without running the upgrade test from the last published ad hoc release: that moves the app from the `none` category to a new one, which is the one change this document cannot vouch for.
- Every release runs the upgrade test (`docs/releasing.md`).

## Known gaps

- Releases carry `com.apple.security.get-task-allow` (Xcode adds it when signing ad hoc). It lets a debugger attach to the app. Removing it changes the entitlement set, so it waits for a release with its own upgrade test (`CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO`).
- The wallet key blob is device-bound: a wallet does not move to another Mac. That is by design.

## Release record

| Release | Upgraded from | Result |
|---|---|---|
| 0.1.1 | 0.1.0 | Opened the same wallet, tag and history (step 2 above). Touch ID signing: recorded below once done. |
| 0.1.2 (published, from the disk image) | 0.1.1 | Identity check passed inside the build. Opened the same wallet: same address (the relay saw the deploy call and the polling for it), balance 24.5 USDC, tag `dumto`, descriptor, key file and faces file byte-identical to the backup, owner record unchanged, no sandbox denial. **Touch ID signing: a 5 USDC hiy to another wallet was signed with Touch ID in the earlier 0.1.2 candidate (same identity, different build hash because the scroll fade was added afterwards) and the relay lists it as success. The final image was not signed from again.** |
| 0.1.3 (published, from the disk image) | 0.1.2 | Identity check passed inside the build. Opened the same wallet: same address (the relay saw the deploy call and the polling for it), balance 19.5 USDC, tag `dumto`, descriptor, key file and notes byte-identical to the backup, owner record unchanged. The faces file changed on purpose: the new build remembered `@hiy_friend`, found by its tag, as the person who hiy'd this wallet. **Touch ID signing was not run on this build** (it needs a person at the Mac); the identity is the one that signed in 0.1.2. |
| 0.1.4 (first with the updater), updated in place to a test 0.1.5 | 0.1.3 | **Updater test on this Mac, real wallet, backed up first:** the 0.1.4 build (from its disk image) read a local feed, downloaded the 0.1.5 image, and on quit installed it over itself (version 0.1.4 to 0.1.5, new build number). The updated app passes `codesign --verify --deep --strict`, identifier `app.hiy.mac`, ad hoc. It opened the same wallet: balance 19.5 USDC, tag `dumto`, the relay saw its polling for the same address, descriptor, key file, notes and faces byte-identical to the backup, container owner record unchanged. The entitlements gained the two Sparkle helper lookups (D-102); the owner record is by identifier, so it is unaffected. **Not run:** Touch ID signing from an updated build (needs a person at the Mac); an update on a second Mac; an update of a copy in /Applications. |
