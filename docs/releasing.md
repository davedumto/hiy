# Releasing the Mac app

There is no Apple Developer Program membership, so the app is **ad hoc signed and not notarized**. macOS blocks it the first time and the person approves it once with "Open Anyway" (README, "Install Hiy for Mac"). This is a testnet app.

## Build the disk image

    ops/release/build-mac.sh            # writes build/release/Hiy-<version>-mac.dmg and a .sha256 next to it

The script builds a Release app for Apple silicon and Intel, signs it ad hoc, checks the signature, checks that no path of this Mac is inside the bundle, puts it in a disk image next to an Applications shortcut (`hdiutil`), checks that the app inside the image still passes the signature check, and prints the checksum. It takes about three minutes. The version is `MARKETING_VERSION` in `ios/HiyApp.xcodeproj`.

What was checked on 2026-12-20 for `Hiy-0.1.1-mac.dmg` (14 MB): both architectures present, signature `adhoc`, `codesign --verify --deep --strict` passes on the copy inside the mounted image, the app sandbox is on with network client and microphone only, the `hiy` URL scheme is in the Info.plist, and `spctl` rejects it with the quarantine flag set, which is the expected "Open Anyway" case. A Secure Enclave key can be made and reopened by an ad hoc signed program on this Mac (small test program, not the app).

**Not verified:** running the disk image on a second Mac (that is `docs/second-mac-test.md`), a Mac without Touch ID or without the Secure Enclave, and macOS versions other than this one.

## Publish (you do this; nothing here publishes)

    cd build/release
    shasum -a 256 -c Hiy-0.1.1-mac.dmg.sha256
    gh release create v0.1.1 Hiy-0.1.1-mac.dmg Hiy-0.1.1-mac.dmg.sha256 \
      --title "Hiy 0.1.1 for Mac (testnet)" \
      --notes "Testnet only: test USDC, no real money. Not notarized: follow Install Hiy for Mac in the README. SHA-256 in the .sha256 file."

Then put the release address into the README (the placeholder in "Install Hiy for Mac"). The repository has no remote yet, so a remote on GitHub has to exist first.

## What the build points at

The hosted testnet relay (`docs/ops/hosting.md`). `defaults write app.hiy.mac HIYRelayURL http://127.0.0.1:8787` points a copy at a local relay instead.
