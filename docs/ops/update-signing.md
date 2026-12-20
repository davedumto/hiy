# The update signing key

Every update the Mac app installs is checked against one key (D-102). The app carries the **public** half (`SUPublicEDKey` in `ios/HiyMacSupport/Info.plist`). The **private** half signs each release's disk image. An update that is not signed with it is refused, so whoever holds the private half can push code to every installed copy of Hiy. Treat it like the wallet keys of the testers.

## Where it lives

- In the login keychain of the Mac that publishes, as a Sparkle key under the account name `hiy` (made once with Sparkle's `generate_keys --account hiy`). Keychain Access shows it as an item named for `https://sparkle-project.org` with the account `hiy`.
- Nowhere else: not in the repository, not in CI, not in a chat, not in a log. `ops/release/add-to-appcast.sh` and `publish-mac.sh` call `sign_update --account hiy`, which reads it from the keychain and prints only the signature.
- The first time `sign_update` runs macOS asks whether it may use the key. Choose **Always Allow**, or the dialog comes back on every release.
- It disappears if the keychain or the Mac is erased. A Time Machine backup carries the keychain, but do not rely on that: make the encrypted backup below.

## Back it up (steps for you to run; do not paste the output anywhere)

Sparkle's tool can write the private key to a file. The file is the key in clear text, so it exists only for the minute it takes to encrypt it.

1. In Terminal, in a folder that is not inside a synced or backed-up location (not Desktop, Documents or iCloud Drive): `cd ~/Desktop/hiy/ios/Packages/HiyKit/.build/artifacts/sparkle/Sparkle/bin` (run `swift package resolve` in `ios/Packages/HiyKit` first if it is missing).
2. Export: `./generate_keys --account hiy -x /tmp/hiy-update-key`. The keychain may ask for permission.
3. Encrypt it with a passphrase you will not lose: `openssl enc -aes-256-cbc -pbkdf2 -salt -in /tmp/hiy-update-key -out ~/hiy-update-key.enc`. Choose a long passphrase and keep it in your password manager, not next to the file.
4. Delete the clear file at once: `rm -P /tmp/hiy-update-key` (and check `ls /tmp/hiy-update-key` says it is gone).
5. Copy `~/hiy-update-key.enc` to two places that are not this Mac and not GitHub: an encrypted USB drive, and your password manager's file storage. Then delete `~/hiy-update-key.enc` from the Mac if you like; the keychain still has the key.
6. Prove the backup works before you need it, on a spare Mac or in a throwaway keychain account: `openssl enc -d -aes-256-cbc -pbkdf2 -in hiy-update-key.enc -out /tmp/check-key`, then `./generate_keys --account hiy-restore-test -f /tmp/check-key`, then `./generate_keys --account hiy-restore-test -p` must print the same public key as `SUPublicEDKey`. Delete `/tmp/check-key` and the test account afterwards.

To put the key on another Mac that will publish: decrypt as in step 6 and import it with `./generate_keys --account hiy -f <file>`, then delete the clear file.

Never: commit the key or the encrypted file to this repository (it is public), print it, put it in an environment variable of a CI job without a separate decision, or email it.

## If it is lost

What Sparkle's own documentation says (read 2026-12-20, sparkle-project.org/documentation, "Rotating signing keys"): an app can change its signing key by shipping an update that changes **either** its Apple code-signing certificate **or** its EdDSA key, but the documented path is for apps signed with an Apple Developer ID. Hiy is signed ad hoc (D-097) and has no Apple certificate, so there is **no documented way to move installed copies to a new key**. The documentation does not say what installed apps do after a total loss.

So, planning for the worst:

- Installed copies keep running. They cannot receive a signed update, because nothing you sign now matches the key they trust.
- Fixing it means every tester downloads a new version by hand once (the first manual disk image since 0.1.4), and that version carries a **new** public key. Updates work again from then on.
- Steps: make a new key (`./generate_keys --account hiy2`), put its public half in `Info.plist`, build, run the upgrade test, publish the disk image as a normal GitHub release with a note that says "download this one by hand", change `--account hiy` to `--account hiy2` in `add-to-appcast.sh`, and say so in DECISIONS.md. Do not publish a feed entry signed by the new key until testers have the new build: the old builds would refuse it, which is harmless but noisy.
- A **stolen** key is worse than a lost one: assume a hostile update is possible. Rotate as above at once, take the feed down (empty `appcast.xml` on `main`), and tell the testers to reinstall by hand.

## Rotating on purpose

Rotation has the same cost as a loss (a manual download for everyone) while Hiy has no Apple certificate. So rotate only if the key may have leaked, and do it as in "If it is lost". With a paid Apple Developer Program membership and a Developer ID certificate, Sparkle's documented rotation (change the key or the certificate in one update, never both) would let an update carry the change; that is a reason to revisit D-097 after the hackathon, not before.

## What an update can and cannot do

The signature proves the file came from the holder of the key and was not changed. It does not prove the release is good. The gate against a bad release is `ops/release/publish-mac.sh`: it refuses unless the upgrade-test record passes for the exact image (the wallet files unchanged, the identity unchanged, a Touch ID send from the new build) and the identity check passes. See `docs/releasing.md`.
