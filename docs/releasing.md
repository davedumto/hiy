# Releasing the Mac app

There is no Apple Developer Program membership, so the app is **ad hoc signed and not notarized**. macOS blocks it the first time and the person approves it once with "Open Anyway" (README, "Install Hiy for Mac"). This is a testnet app.

## Build the disk image

    ops/release/build-mac.sh            # writes build/release/Hiy-<version>-mac.dmg and a .sha256 next to it

The script builds a Release app for Apple silicon and Intel, signs it ad hoc, checks the signature, checks that no path of this Mac is inside the bundle, puts it in a disk image next to an Applications shortcut (`hdiutil`), checks that the app inside the image still passes the signature check, and prints the checksum. It takes about three minutes. The version is `MARKETING_VERSION` in `ios/HiyApp.xcodeproj`.

What was checked on 2026-12-20 for `Hiy-0.1.1-mac.dmg` (14 MB): both architectures present, signature `adhoc`, `codesign --verify --deep --strict` passes on the copy inside the mounted image, the app sandbox is on with network client and microphone only, the `hiy` URL scheme is in the Info.plist, and `spctl` rejects it with the quarantine flag set, which is the expected "Open Anyway" case. A Secure Enclave key can be made and reopened by an ad hoc signed program on this Mac (small test program, not the app).

**Not verified:** running the disk image on a second Mac (that is `docs/second-mac-test.md`), a Mac without Touch ID or without the Secure Enclave, and macOS versions other than this one.

## Upgrade test (required for every release)

A release must open the wallet the previous release made (`docs/ops/upgrade-safety.md` says why). Nothing is published until this passes, and the result goes in the release record at the bottom of that file.

1. `ops/release/check-identity.sh <new Hiy.app>` passes (the build script already ran it). If it fails, stop: read upgrade-safety.md.
2. Keep the previous release's app (download it from the Releases page, never from a build folder) and back up the container: copy `~/Library/Containers/app.hiy.mac/Data/Library/Application Support/hiy` and `Preferences/app.hiy.mac.plist` to a private folder.
3. Quit Hiy. Open the **previous** release. Note the wallet address, the balance and the tag (`cd relay && npm run wallet:status -- <C address> <relay url>`) and that the history shows.
4. Quit it. Open the **new** build from the disk image, the way a tester would. Check: same address, same balance, tag `@name` still reserved, history intact, no macOS message about accessing data from other apps, the relay log shows the deploy and the polling for the same address.
5. In the new build make a hiy to the dev friend (`docs/dev-friend.md`) with Touch ID. It must send, and `npm run dev:friend -- status` must show it arrived.
6. Compare the three container files (descriptor, key file, faces) with the backup: unchanged except for what the new build wrote on purpose.

## Updates (D-102)

Installed copies of 0.1.4 and newer update themselves from `appcast.xml` on `main`. After the upgrade test passes:

1. Publish the disk image first (below). The feed points at that file, so it must exist before the feed does.
2. `ops/release/add-to-appcast.sh build/release/Hiy-<version>-mac.dmg` signs the image with the update key in this Mac's login keychain (account `hiy`) and adds the item to `appcast.xml`. It prints the version and build number and does not commit.
3. Commit and push `appcast.xml` to `main`. Installed apps see the update within the hour.

Try an update on this Mac before publishing: build the new version, run the script with `APPCAST=<a copy of appcast.xml>`, serve that folder (`python3 -m http.server`), change the item's URL to the local server, and `defaults write app.hiy.mac HIYUpdateFeedURL http://127.0.0.1:<port>/appcast.xml` (delete the key afterwards). A build number must be higher than the installed one; each `build-mac.sh` run makes a new one.

The private key must not be lost: without it no update can be signed and every installed copy would need a manual download once more. Back it up (Keychain Access, "Sparkle" or the `hiy` item, export) to somewhere private, never the repository.

## Publish (you do this; nothing here publishes)

    cd build/release
    shasum -a 256 -c Hiy-0.1.1-mac.dmg.sha256
    gh release create v0.1.1 Hiy-0.1.1-mac.dmg Hiy-0.1.1-mac.dmg.sha256 \
      --title "Hiy 0.1.1 for Mac (testnet)" \
      --notes "Testnet only: test USDC, no real money. Not notarized: follow Install Hiy for Mac in the README. SHA-256 in the .sha256 file."

Then put the release address into the README (the placeholder in "Install Hiy for Mac"). The repository has no remote yet, so a remote on GitHub has to exist first.

## What the build points at

The hosted testnet relay (`docs/ops/hosting.md`). `defaults write app.hiy.mac HIYRelayURL http://127.0.0.1:8787` points a copy at a local relay instead.
