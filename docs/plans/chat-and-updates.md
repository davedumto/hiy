# Plan: encrypted chat and automatic updates

Written 2026-12-20. Nothing here is built yet except where it says so. Decisions that change the spec go in `docs/DECISIONS.md` when they are made.

## Order

1. Hide the text box in real conversations (small, honest, same day). **Done 2026-12-20 (D-098).**
2. Automatic updates (about one day, needs two approvals, see below). **Built 2026-12-20 (D-102); the approvals were given.**
3. Encrypted chat (about two days). **Post-hackathon (D-100).**

## 1. Hide the text box (done)

The box in a conversation only adds the text to the sender's own screen (`AppModel.sendNote`); nothing is sent. Until chat exists, it shows only while sample data is on. Test: a real conversation has no text box; the sample one still does.

## 2. Automatic updates (the way Hush does it) (post-hackathon)

Hush (`~/Desktop/JBLCompanion`) uses Sparkle 2.10.0. The pieces, and what Hiy needs:

| Piece | Hush | Hiy |
|---|---|---|
| Updater | `SPUStandardUpdaterController(startingUpdater: true)` made at launch | same, made in the app glue, kept alive for the app's life |
| Feed | `SUFeedURL` in Info.plist, `appcast.xml` served raw off `main` | `https://raw.githubusercontent.com/davedumto/hiy/main/appcast.xml` |
| Signing | EdDSA key pair; public half in Info.plist (`SUPublicEDKey`), private half in a CI secret | new key pair made on this Mac, private half stays in the login keychain |
| Checks | `SUEnableAutomaticChecks`, every 86400 s | same, plus a check at launch |
| Build number | UTC timestamp as `CFBundleVersion`, because Sparkle compares that and not the version name | same, in `ops/release/build-mac.sh` |
| Publish | tag push runs CI, which signs and edits the feed | `ops/release/publish-mac.sh` run on this Mac: build, sign, add the feed entry, print the `gh` commands |
| Menu | "Check for Updates..." row | same, in the right-click menu |

What is different for Hiy, because the app is sandboxed (Hush is not):

- Sparkle needs `SUEnableInstallerLauncherService` and two mach-lookup exceptions (`<bundle id>-spks`, `<bundle id>-spki`) in the entitlements. Hoy has exactly these.
- Automatic download and install: `SUAutomaticallyUpdate` on, so the update downloads in the background and installs when the app quits or restarts. It never restarts the app by itself in the middle of something.
- A "new version" notice: Sparkle's gentle reminders for menu bar apps (`supportsGentleScheduledUpdateReminders`), with a small badge on the menu bar icon and a line at the top of the popover until the user installs.

Approvals needed before building: add the Sparkle package (download from github.com/sparkle-project/Sparkle), and generate the signing key.

Risks, all unverified until tested here:

- Sandbox plus ad hoc signing: macOS may treat the replaced app as a different program and ask for access to its data, or lose the wallet key file. Test A to B on this Mac before relying on it.
- The first updater build must be installed by hand; 0.1.x builds have no updater.
- The feed is only as live as `main`: a release is not visible to users until the feed is pushed.

Test plan: build 0.1.2 and 0.1.3 locally, serve a local feed, install 0.1.2, see the notice, let it update to 0.1.3, confirm the wallet and the Touch ID key still work and the balance is the same.

## 3. Encrypted chat (post-hackathon)

Messages go through the relay as sealed envelopes. The relay never has the text.

Keys:

- Each Mac makes a second Secure Enclave key for key agreement (P-256), separate from the signing key.
- The public half is published to the relay for the account, signed with the wallet's passkey. The relay checks the signature.
- One active device key per account: the newest one registered receives new messages.

One message:

- The sender's app makes a throwaway key, agrees a shared secret with the friend's public key, derives a key with HKDF, and seals the text with ChaCha20-Poly1305.
- The message id, sender and friend are bound in as associated data, so an envelope cannot be moved or replayed to someone else.
- A second envelope is sealed to the sender's own key so history is readable later.
- The relay stores both envelopes and the metadata (who, when, size).

Relay:

- `PUT /v1/keys` (signed): publish a key.
- `GET /v1/keys?account=`: read a key.
- `POST /v1/messages` (signed session): store an envelope pair; the client's message id makes retries safe.
- `GET /v1/messages?since=` (session): the account's envelopes after a cursor.
- Limits: message size, a rate limit per account, no message to an account without a key.

App:

- Poll with the hiy refresh (every few seconds while open, 15 to 30 s otherwise); later a held-open connection if polling feels slow.
- Message store on the Mac (decrypted text kept in the app's container only).
- States: sending, sent, failed with retry. The chime on a received message. A local notification, asking permission once.
- Decrypt failures show "can't be read on this Mac" and never crash.

Tests:

- Crypto: round trip, tampered text fails, wrong key fails, moved envelope fails, own copy opens.
- Relay: a stored message never contains the text (read the database file), unsigned key publish refused, size and rate limits, duplicate id is one message.
- App: send, receive, retry after offline, ordering, the key changing.
- End to end on the hosted relay with two throwaway friends (like `dev-friend.ts`).

Known limits, to be written in the README:

- The relay sees who talks to whom, when, and how long the message is.
- One device per account; old messages do not follow a wallet to a new Mac (no iCloud Keychain without the paid program).
- Trust on first use: the relay could hand out a wrong key. A safety code to compare is a later addition.
- No messages to a phone number that is not on Hiy yet.

Not possible without the paid Apple Developer Program: CloudKit (Hoy's route), push notifications, notarization.
