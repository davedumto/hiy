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

## Publish (D-102)

Every installed app finds a release through the update feed within the hour, so nothing is published by hand any more:

1. Build, then run the upgrade test above on that exact image.
2. Make sure the encrypted backup of the update key exists (once, `docs/ops/update-signing.md`).
3. Record the test: `ops/release/record-upgrade-test.sh --dmg build/release/Hiy-<version>-mac.dmg --backup <backup folder> --address C... --expect-tag <tag> --touch-id-sent`. Commit the record (`ops/release/upgrade-tests/<version>.txt`) and merge to `main`, pushed.
4. Write the release notes to a file, then `ops/release/publish-mac.sh <version> --notes-file <file>`. It refuses unless the record passes for this exact image, the identity check passes, `main` is clean and equal to `origin/main`, and neither the release nor the feed entry exists. Then it signs the image with the update key (click Always Allow on the keychain dialog), creates the GitHub release, checks the file downloads, and pushes the feed entry last.

If it stops after signing, `appcast.xml` has an uncommitted entry: `git show HEAD:appcast.xml > appcast.xml`. The gates are tested by `ops/release/test-release-gates.sh`.

Try an update on this Mac before publishing: build the new version, run `add-to-appcast.sh` with `APPCAST=<a copy of appcast.xml>`, serve that folder (`python3 -m http.server`), change the item's URL to the local server, and `defaults write app.hiy.mac HIYUpdateFeedURL http://127.0.0.1:<port>/appcast.xml` (delete the key afterwards). A build number must be higher than the installed one; each `build-mac.sh` run makes a new one.

The update key: `docs/ops/update-signing.md` (where it is, the encrypted backup, what a loss costs).

## What the build points at

The hosted testnet relay (`docs/ops/hosting.md`). `defaults write app.hiy.mac HIYRelayURL http://127.0.0.1:8787` points a copy at a local relay instead.
