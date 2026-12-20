> The iOS target this spike used was removed from main on 2026-12-20 (D-085). Check out the tag `archive/ios-app` to run it.

# Spike B: passkey registration and assertion on iOS

Updated 19 Dec 2026: history. There is no native iOS app and no paid Apple Developer Program (D-065), so this spike will not run on a device and `RP_ID` and `TEAM_ID` are no longer blockers for it. The signing code it produced is the base of the Mac signer (D-047) and the pure logic still applies to the web passkey (D-066). See PLATFORMS.md.

Status: **PARTIAL.** The code is written, builds for the simulator and for the device SDK, and the
pure logic is covered by 73 host tests that pass. **It has not run on a physical device**, and no
passkey has been created. The device part is blocked on three things, listed first.
Date: 2026-12-19. Settles (once run on device): SPEC 3.2 "Registration flow" steps 1 to 4.

## Why the device part did not run

1. **RP_ID domain control is not confirmed, so I stopped that part as the brief requires.**
   SPEC 2.3 proposes `hiy.app`. What I could observe: it resolves (A `179.237.108.212`, nameservers
   `ns1/ns2.hoststar.hosting`) and `https://hiy.app/.well-known/apple-app-site-association` returns
   **HTTP 404**. DNS does not show who owns it, so I cannot say we control it.
   `PasskeyConfig.rpID` is therefore `nil` and the Register/Sign buttons stay disabled.
2. **No code-signing identity on this Mac** (`security find-identity -v -p codesigning` reports
   0 valid identities), and the Team ID needed for the AASA file is unknown to me.
3. **The only attached device is an iPad**, not an iPhone: "Davids Ipad", iPad (A16), paired and
   available. Passkey APIs behave the same, and the iPhone-only app (`TARGETED_DEVICE_FAMILY = 1`)
   runs on an iPad in compatibility mode, but the brief says iPhone.

## How to run

Tests (no device needed, runs on the Mac):

```sh
cd ios/Packages/HiyKit && swift test   # the spike's 73 tests are part of the HiyPasskeyTests target
```

Build the app (no signing needed):

```sh
cd ios
xcodebuild -project HiyApp.xcodeproj -scheme HiyApp \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

### To finish the on-device run

1. Decide the domain (QUESTIONS in the session report). Set `PasskeyConfig.rpID` in
   `ios/HiyApp/Spike/PasskeyConfig.swift`.
2. Add the Associated Domains capability with `webcredentials:<RP_ID>` and select a signing team in Xcode.
3. Serve this file at `https://<RP_ID>/.well-known/apple-app-site-association`, `application/json`,
   no redirects, no `.json` extension:

   ```json
   { "webcredentials": { "apps": ["<TEAM_ID>.app.hiy.ios"] } }
   ```
4. Run on the device, tap **Register**, then **Sign**, and paste the log (Copy log button) into this file.

## What was built

| Piece | File | Notes |
|---|---|---|
| Spike screen (two buttons, selectable log) | `ios/HiyApp/Spike/PasskeySpikeView.swift`, `PasskeySpikeModel.swift` | Register: random 32-byte challenge and random 32-byte `userID`. Sign: fixed 32-byte challenge, restricted to the registered credential. Both set `userVerificationPreference = .required` (the on-chain verifier rejects assertions without UV, spike C section 4). |
| CBOR decoder | `ios/Packages/HiyKit/Sources/HiyPasskey/CBOR.swift` | Hand-written, see decision below. |
| COSE key to 65-byte public key | `COSEKey.swift` | Requires kty 2, alg -7, crv 1, 32-byte x and y, and a point CryptoKit accepts as on the curve. Output is `0x04 || x || y`. |
| Authenticator data | `AuthenticatorData.swift` | Parses rpIdHash, flags, signCount, attested credential data, and skips extension data. |
| Attestation object | `AttestationObject.swift` | `{fmt, attStmt, authData}`. The attestation statement is not verified. |
| DER to raw `r||s`, low-S | `P256Signature.swift` | Strict DER parse, `s > n/2` becomes `n - s`. |
| Local verification and verifier rules | `WebAuthnVerifier.swift` (was `WebAuthnAssertion.swift`) | CryptoKit P-256 over `authenticatorData || SHA256(clientDataJSON)`. `OZVerifierRules` lists what the OZ verifier would reject (spike C). |
| Tests | `ios/Packages/HiyKit/Tests/HiyPasskeyTests/` | Fixtures are hand-assembled bytes, independent of the decoder. |

These files now live in the `HiyPasskey` module of the local package `ios/Packages/HiyKit`, which the app links and `swift test` runs on the Mac (D-024). They were first written as `ios/HiyApp/Passkey/*.swift` with a root `ios/Package.swift`.

## What is verified, and how

Verified by the 73 host tests and by the builds:

- **CBOR:** the RFC 8949 Appendix A vectors for integers, strings, arrays, maps, simple values and tags.
  Hostile input: truncation at every item type, declared lengths up to 2^64-1 (no allocation, no crash),
  indefinite lengths, floats, reserved info bytes, invalid UTF-8, integers below `Int64.min`, 5,000-deep
  nesting (rejected at depth 16), trailing bytes.
- **Registration parsing:** COSE key (wrong kty/alg/crv, 31 and 33-byte coordinates, missing y, a point off
  the curve, a coordinate encoded as text); authenticator data truncated at each boundary, credential ID
  length 0 and 1024, extension data, trailing bytes; attestation objects with missing and mistyped fields
  and an Apple-style `x5c` statement.
- **DER to low-S:** high-S flipped to `n - s`; the `s = floor(n/2)` and `floor(n/2)+1` boundary; short
  components padded to 32 bytes; a 33-byte DER integer; zero, negative, `>= n`, long-form, and trailing-byte
  inputs rejected. 300 CryptoKit signatures all convert to low-S and still verify.
- **The hard-coded group order n** is checked against CryptoKit: if `(r, s)` verifies then `(r, n - s)` must
  too, which only holds when `n` is the real curve order. It does.
- **Local verification:** valid assertions verify; a flipped bit in authData, clientDataJSON, signature or
  key makes verification fail.
- **High-S is common in practice for CryptoKit-generated signatures:** the 300-signature test asserts at
  least one high-S signature appeared, and it did. This confirms why normalization is needed (spike C
  section 5). **It is not evidence about the iPhone's platform authenticator**, which I could not observe.

Not verified (needs the device run):

- That `ASAuthorizationPlatformPublicKeyCredentialRegistration.rawAttestationObject` for an iCloud Keychain
  passkey parses with this code (expected `fmt` `none`, flags `UP|UV|BE|BS|AT`, but unseen).
- That the platform authenticator's DER signatures need normalization at the rate the CryptoKit sample shows.
- The credential ID length and `clientDataJSON` shape iOS actually returns.
- That `.required` produces the UV flag the OZ verifier demands.
- Everything about Associated Domains and AASA fetching.

## Decision: hand-written CBOR decoder instead of an SPM package

A maintained package exists: `valpackett/SwiftCBOR` (Unlicense, 177 stars, last push 2026-12-04, not archived).
I did **not** audit it, so I cannot say it is worse. I chose a minimal decoder because:

- The decoder needs only a handful of types and sits on the signing path of a wallet; the surface we
  accept is smaller than a general codec's (no floats, no indefinite lengths).
- Every length is checked against the remaining input before allocation, nesting is capped, and these
  properties are covered by tests.
- It adds no dependency to the iOS target before the 29 Dec deadline.

The cost: we own about 110 lines of decoder (180 with comments) plus its tests. It is isolated behind
`CBORDecoder.decode` and `decodeFirst`, so swapping in a package later touches one file. If you would
rather take the package, say so and I will replace it and keep the tests.

## What the Soroban side takes from this

(From spike C; fields map one to one.)

| Spike B output | Goes into |
|---|---|
| `publicKey` (65 bytes) followed by the credential ID | `Signer::External(verifier, key_data)`, `key_data = pubkey65 \|\| credentialId` |
| signature, raw 64 bytes, low-S | `WebAuthnSigData.signature` |
| `authenticatorData` | `WebAuthnSigData.authenticator_data` |
| `clientDataJSON` bytes | `WebAuthnSigData.client_data` |

**Gap:** the Sign step here uses a fixed constant as its challenge. The real challenge must be
`base64url(sha256(XDR(AuthDigestPreimage)))` (spike C section 4), and that XDR encoder does not exist
yet. `OZVerifierRules` accepts any 32-byte digest, so it will check the real flow unchanged.

## Sample output

No device output exists yet, so I am not pasting any: invented values would look like evidence.
This is the shape the log will have, with placeholders (not real values):

```
--- REGISTER ---
attestation format: none
authenticator flags: 0x5d
clientData type: webauthn.create
clientData challenge matches: true
credentialId (base64url, N bytes): <base64url>
publicKey (65 bytes, hex): 04<64 hex chars x><64 hex chars y>
--- SIGN ---
authenticatorData (hex): <hex>
clientDataJSON: {"type":"webauthn.get","challenge":"<43 chars>","origin":"https://<RP_ID>", ...}
signature DER (70-72 bytes): <hex>
signature raw r||s (64 bytes): <128 hex chars>
low-S: true (s was flipped: true|false)
credentialId matches stored: true
LOCAL VERIFY (CryptoKit P256): PASSED
OZ verifier rules: none violated
```
