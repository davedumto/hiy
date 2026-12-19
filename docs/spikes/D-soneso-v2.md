# Spike D: Soneso stellar-ios-mac-sdk vs credentials v2 (protocol 30)

Date: 2026-12-19. Branch: `chore/soneso-check`. Time spent: well inside the 30 minute cap.

**Result: nothing to write ourselves.** Soneso 3.18.0 already ships every XDR type we need for credentials v2 and the v2 host preimage. It encodes our `AuthDigestPreimage` ScVal byte for byte. It compiles in Swift 6 language mode with zero warnings. `HiyStellar/XDR+V2.swift` is therefore **not created**.

## Version

| Item | Value |
|---|---|
| Package | `https://github.com/Soneso/stellar-ios-mac-sdk` |
| Version | **3.18.0** (tag), commit `01c2af5a3ea33599d453601b41d8de137ba1bb83`, 2026-12-10 |
| Licence | Apache-2.0 |
| `swift-tools-version` | 6.0 (so the package itself builds in Swift 6 language mode) |
| Platforms declared | iOS 15, macOS 12 (we need iOS 17, fine) |
| Product we would use | `stellarsdk` (targets `stellarsdk` + `ed25519C`) |

## Q1. Does it have XDR types for credentials v2 and the v2 host preimage?

**Yes.** All paths are relative to `stellarsdk/stellarsdk/` inside the Soneso repo.

| Need | Type / case | File |
|---|---|---|
| Credentials v2 arm | `SorobanCredentialsXDR.addressV2(SorobanAddressCredentialsXDR)` (the enum also has `.sourceAccount`, `.address` (v1), `.addressWithDelegates`) | `responses/xdr/SorobanCredentialsXDR.swift` |
| Arm discriminant | `SorobanCredentialsType.addressV2 = 2` | `responses/xdr/SorobanCredentialsType.swift` |
| v2 address credentials body | `SorobanAddressCredentialsXDR` (address, nonce, signatureExpirationLedger, signature) | `responses/xdr/SorobanAddressCredentialsXDR.swift` |
| v2 host preimage | `HashIDPreimageSorobanAuthorizationWithAddressXDR` (networkID, nonce `Int64`, signatureExpirationLedger `UInt32`, address, invocation) | `responses/xdr/HashIDPreimageSorobanAuthorizationWithAddressXDR.swift` |
| Preimage union arm | `HashIDPreimageXDR.sorobanAuthorizationWithAddress(...)` | `responses/xdr/HashIDPreimageXDR.swift` |
| Envelope type tag | `EnvelopeType.sorobanAuthorizationWithAddress = 10` | `responses/xdr/EnvelopeType.swift` |
| Picks the right preimage per arm | `SorobanAuthorizationEntryXDR.buildPreimage(network:)`: v1 gives `.sorobanAuthorization`, v2 and withDelegates give `.sorobanAuthorizationWithAddress` | `xdr_helpers/SorobanAuthorizationEntryXDR+Helpers.swift` |
| Decode from base64 | `SorobanAuthorizationEntryXDR(fromBase64:)` | same file |

Note for D-018: `buildPreimage` selects the v1 or v2 preimage purely from the credentials arm. Our client must still reject a v1 (`.address`) entry with a typed error, because the arm decides which digest the user is shown.

## Q2. Does it encode ScVal maps, structs and i128 so we can build `AuthDigestPreimage`?

**Yes, proven against the vectors.**

| Need | API | File |
|---|---|---|
| ScVal union | `SCValXDR` with `.map([SCMapEntryXDR]?)`, `.vec([SCValXDR]?)`, `.symbol(String)`, `.bytes(Data)`, `.u32`, `.address(SCAddressXDR)`, `.i128(Int128PartsXDR)` | `responses/xdr/SCValXDR.swift` |
| Map entry | `SCMapEntryXDR(key:val:)` | `responses/xdr/SCMapEntryXDR.swift` |
| i128 | `Int128PartsXDR(hi: Int64, lo: UInt64)` | `responses/xdr/Int128PartsXDR.swift` |
| Encoder | `XDREncoder.encode(_:)` | `utils/xdrCodable/XDREncoder.swift` |

Gotcha: `InvokeContractArgsXDR.functionName` is `Data`, not `String`. Use `functionNameString` (a `String?` helper) when comparing to `"transfer"`.

### Proof run

Source: [D-soneso-v2-check/Sources/check/main.swift](D-soneso-v2-check/Sources/check/main.swift). It loads `docs/vectors/auth-digest.json`, decodes the recorded v2 entry, and recomputes the chain. Run it with:

```
cd docs/spikes/D-soneso-v2-check
swift run check ../../vectors/auth-digest.json
```

Output (Swift 6.4.2, macOS arm64):

```
PASS recorded entry decodes as SorobanCredentialsXDR.addressV2
PASS preimage case is .sorobanAuthorizationWithAddress
PASS 1 host preimage XDR equals vector
PASS 2 host payload equals vector
PASS 3 AuthDigestPreimage XDR equals vector
PASS 4 digest equals vector
PASS 5 challenge equals vector
PASS root function name is transfer
PASS i128 arg equals Int128PartsXDR(hi:0, lo:25000000)
PASS sub-invocations are readable (count = 0)
PASS OZSmartAccountAuth.computeEntryAuthDigest payload equals vector
PASS OZSmartAccountAuth.computeEntryAuthDigest digest equals vector
ALL PASS
```

Steps 1 to 5 are the vector's `1_hostSignaturePreimageXdr`, `2_hostSignaturePayload`, `3_authDigestPreimageXdr`, `4_authDigest`, `5_challenge`. The `AuthDigestPreimage` map was built by hand with `SCValXDR.map` using the sorted keys `account`, `context_rule_ids`, `signature_payload`.

## Q3. Does it compile in our Swift 6 language mode?

**Yes, with no isolation of any kind.** The throwaway package sets `.swiftLanguageMode(.v6)` on our target and depends on Soneso 3.18.0.

- Clean build (`rm -rf .build && swift build`): **181 of 182 steps, `Build complete`, 0 warnings, 0 errors**, covering the whole SDK plus our target.
- No `@preconcurrency import` was needed, and no wrapper module.
- The only errors seen were in my own spike code (a global mutable counter, which strict concurrency correctly rejected). They were fixed in the spike and say nothing about the SDK.

Not verified here: the iOS device and simulator SDKs (no simulator is installed on this machine). The SDK declares iOS 15, and Part B builds with `xcodebuild` against the iPhoneOS SDK, which will confirm that.

## Own XDR written

**None.** `HiyStellar/XDR+V2.swift` is not needed.

## Discovery: Soneso ships an OpenZeppelin smart-account module

`stellarsdk/stellarsdk/smartaccount/oz/` contains a Swift port of the OZ smart-account client: `OZSmartAccountAuth`, `OZMultiSignerManager`, `OZTransactionOperations` and more. Relevant API in `OZSmartAccountAuth.swift`:

```swift
public enum OZAuthDigestScheme { ... case preimageV1 ... }
public static func computeEntryAuthDigest(entry:expirationLedger:networkPassphrase:contextRuleIds:scheme:)
```

With `scheme: .preimageV1` it produced the same payload and digest as our vectors (the last two PASS lines above). Its own test fixture `auth_digest_cross_sdk_fixture.json` is generated from the OZ Rust code, so this is a second independent check of our vectors.

This overlaps with D-001 and D-010 (own signer, client builds the digest). **Decision needed from the CTO, see QUESTIONS in the session report:** should HiyStellar depend on Soneso's OZ module for the digest, signing and payload encoding, or keep our own?

What I did in the meantime: followed the prompt and wrote our own `AuthDigest` and `WebAuthnSigData` / `AuthPayload` encoders in HiyStellar. I use Soneso only for XDR types and the encoder, and keep `OZSmartAccountAuth.computeEntryAuthDigest` as an independent cross-check in tests. Reasons to keep our own as the default:

1. The security-critical bytes (what the user is shown and signs) stay in a small module we fully read and test against our own vectors (D-022).
2. The OZ module is a general smart-account SDK (about 20,700 lines across `smartaccount/`, 33 files in `smartaccount/oz/`), a much bigger surface than the few functions we need.
3. Switching later is cheap, because the vectors pin the behaviour of whichever implementation we use.

Reasons to switch: less code to maintain, and a second team reviews the digest logic.
