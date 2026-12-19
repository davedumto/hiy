# Onboarding: "No sign-up. Just your Touch ID." (Mac) and the passkey flow (web)

Updated 19 Dec 2026: see D-065, D-066 and PLATFORMS.md. **The iCloud model in this document is the web passkey model only.** On the Mac the wallet key is a Secure Enclave key behind Touch ID that stays on that Mac (D-047), so the Apple ID is not the account, there is no iCloud descriptor to wait for, and a new Mac starts a new wallet. The Mac headline is "No sign-up. Just your Touch ID." There is no iPhone app. The web app is planned and not built, so the states for iCloud Keychain and `waitingForICloud` below describe a design that no shipped client uses yet (what the current Mac build does with them: UNVERIFIED). Rule 1 ("One wallet per Apple ID") is the web rule; on a Mac it is one wallet per Mac.

First launch, reinstall and new device in one flow. The Apple ID is the account. There is no server-side sign-up. The decisions behind it: D-026 (own signing path), D-031 (L5 model), D-032 (L6 existing-wallet check, L7 descriptor), D-033 (L8 local address derivation). Vision: `docs/Hiy_Product_Vision.md` section 5, Act 1 and Act 7.

The flow is a pure state machine (`HiyOnboarding`, no UI). The screens only draw the current state and send events.

## Rules the machine keeps

1. **One wallet per Apple ID.** `registering` is reachable only from `offerCreate`, and `offerCreate` is reachable only when the probe found nothing or failed (never when it found a credential). A found credential with a missing descriptor waits for iCloud; it never registers.
2. **Cancel is not an error.** A cancelled passkey sheet returns to `offerCreate` with no banner and writes nothing.
3. **The descriptor is written once, right after the address is derived and before any question is asked.** The passkey's public key cannot be read back later, so the descriptor is the only copy of it besides the one the relay stores at deploy time (D-014, relay index deferred).
4. **The client only uses an address it computed itself** (D-033). The relay's `/predict` is a cross-check. A mismatch blocks every send. "The relay could not be reached" is not a mismatch.
5. **Nothing is deployed or paid for.** The address exists right away and can receive money. Deployment stays lazy and happens on the first send.

## Dependencies (each has a real and a fake implementation)

| Protocol | Job |
|---|---|
| `CredentialProbe` | `findExisting()` returns `.found(credentialId)`, `.none` or `.error`. Real: an assertion request for `RP_ID` with `.preferImmediatelyAvailableCredentials` and a random challenge. |
| `PasskeyRegistrar` | `register()` returns the credential id and the 65-byte public key, or a typed failure (`userCancelled`, `keychainUnavailable`, `noPasscode`, `other`). |
| `DescriptorStore` | `load()` and `save(_:)` of the wallet descriptor as a synchronizable Keychain item. |
| `AddressDeriver` | `derive(publicKey65, credentialId)` computes the C address locally; `crossCheck(...)` asks the relay's `/predict` and returns `.match`, `.mismatch` or `.unavailable`. |
| `ProfileStore` | Keeps the optional display name on the device. Added by the implementation; not one of the four named in the brief. |

The wallet descriptor is `{ version, credentialId, publicKey, cAddress, network, createdAt }`, stored with `kSecAttrSynchronizable = true` and `kSecAttrAccessibleAfterFirstUnlock`.

## State machine

```mermaid
stateDiagram-v2
    [*] --> launching
    launching --> ready: T1 descriptor on this device and its address checks out
    launching --> probing: T2 no descriptor on this device

    probing --> ready: T3 found, descriptor matches
    probing --> waitingForICloud: T4 found, descriptor not here yet
    probing --> descriptorConflict: T5 found, descriptor is for another credential
    probing --> fatalAddressMismatch: T6 found, descriptor address is not the derived one
    probing --> offerCreate: T7 none found
    probing --> offerCreate: T8 probe failed, logged

    waitingForICloud --> ready: T9 descriptor arrived and is valid
    waitingForICloud --> waitingForICloud: T10 retry schedule, then stalled after 30 s
    waitingForICloud --> descriptorConflict: T11 descriptor arrived for another credential
    waitingForICloud --> fatalAddressMismatch: T12 descriptor arrived with a wrong address

    offerCreate --> registering: T13 tap Create my wallet
    registering --> derivingAddress: T14 passkey created
    registering --> offerCreate: T15 user cancelled, no banner
    registering --> iCloudKeychainOff: T16 iCloud Keychain unavailable
    registering --> passcodeRequired: T17 no device passcode
    registering --> offerCreate: T18 other error, short message

    iCloudKeychainOff --> probing: T19 retry
    passcodeRequired --> probing: T20 retry

    derivingAddress --> savingDescriptor: T21 local derivation ok
    derivingAddress --> derivationFailed: T22 derivation threw
    derivationFailed --> derivingAddress: T23 retry
    savingDescriptor --> askName: T24 saved
    savingDescriptor --> saveFailed: T25 Keychain write failed
    saveFailed --> savingDescriptor: T26 retry
    askName --> ready: T27 name saved or skipped

    savingDescriptor --> fatalAddressMismatch: T28 relay cross-check disagrees
    askName --> fatalAddressMismatch: T28 relay cross-check disagrees
    ready --> fatalAddressMismatch: T28 relay cross-check disagrees

    descriptorConflict --> probing: T29 try again
    waitingForICloud --> waitingForICloud: T30 tap Retry when stalled, window restarts
```

`T28` is the background cross-check (L8). It starts when the address is derived (T21) and, on the paths that reach `ready` with an existing descriptor (T1, T3, T9), when the address is accepted. It never changes the state when it agrees or when the relay is unreachable.

## Transitions (one test each)

| # | From | Event | To | Note |
|---|---|---|---|---|
| T1 | launching | start; descriptor present and its address equals the local derivation | ready | Fast path: no passkey sheet on a normal launch. **Added by me, not in the brief; see the session report.** |
| T2 | launching | start; no descriptor | probing | |
| T3 | probing | `.found(id)`; descriptor present, same credential id, address equals the local derivation | ready | |
| T4 | probing | `.found(id)`; no descriptor | waitingForICloud | Never `registering`. |
| T5 | probing | `.found(id)`; descriptor for a different credential id | descriptorConflict | Provisional, fails closed. Question to the CTO. Only reachable when the descriptor arrives after launch: one already on the device at launch is the wallet whichever credential it names (T1), and the probe is not asked. |
| T6 | probing | `.found(id)`; descriptor matches the credential but its address differs from the local derivation | fatalAddressMismatch | |
| T7 | probing | `.none` | offerCreate | |
| T8 | probing | `.error` | offerCreate | The error is logged; no banner. |
| T9 | waitingForICloud | retry finds a valid descriptor | ready | |
| T10 | waitingForICloud | retry finds nothing | waitingForICloud | Delays 1, 2, 4, 8, 15 s (30 s in all); after the last one `stalled = true` and the retries stop. |
| T11 | waitingForICloud | descriptor arrives for another credential id | descriptorConflict | |
| T12 | waitingForICloud | descriptor arrives with a wrong address | fatalAddressMismatch | |
| T13 | offerCreate | tap "Create my wallet" | registering | |
| T14 | registering | registrar returns a key | derivingAddress | |
| T15 | registering | `userCancelled` | offerCreate | No banner. Nothing written. |
| T16 | registering | `keychainUnavailable` | iCloudKeychainOff | |
| T17 | registering | `noPasscode` | passcodeRequired | |
| T18 | registering | any other error | offerCreate | With a short message. |
| T19 | iCloudKeychainOff | retry | probing | Not straight to `offerCreate`: turning iCloud Keychain on can bring an existing wallet in, and creating a second one then would break rule 1. |
| T20 | passcodeRequired | retry | probing | Same reason. |
| T21 | derivingAddress | local derivation ok | savingDescriptor | Cross-check starts in the background. |
| T22 | derivingAddress | derivation throws | derivationFailed | |
| T23 | derivationFailed | retry | derivingAddress | |
| T24 | savingDescriptor | saved | askName | |
| T25 | savingDescriptor | write throws | saveFailed | The registration result stays in memory. |
| T26 | saveFailed | retry | savingDescriptor | |
| T27 | askName | submit a name, or skip | ready | The name is optional. |
| T28 | savingDescriptor, askName, ready | cross-check says `.mismatch` | fatalAddressMismatch | Blocks all sends. |
| T29 | descriptorConflict | try again | probing | |
| T30 | waitingForICloud (stalled) | tap "Retry" | waitingForICloud | Re-reads the descriptor and starts the 30 s window again. It does not run the probe, so no passkey sheet appears. |

## Error states: what the user sees and how they recover

The words live in `shared/copy/en.json` (D-051); this table names the keys.

| State | Trigger | Copy shown | Recovery |
|---|---|---|---|
| `offerCreate` with a message | T18, any registration error not listed below | `onboarding.welcome.error` | Tap the Welcome button (`onboarding.welcome.cta`) again. The error is logged. |
| `offerCreate` after a cancel | T15 | none (the Welcome screen as before) | Tap the Welcome button (`onboarding.welcome.cta`) when ready. |
| `offerCreate` after a failed probe | T8 | none | Same. The failure is logged only. |
| `iCloudKeychainOff` | T16 | `onboarding.keychain.title`, `onboarding.keychain.body` (`ios.onboarding.keychain.body` on iPhone) | "Open Settings" (the app's page in Settings; iOS has no public link to the iCloud Keychain switch). "Try again" runs T19. |
| `passcodeRequired` | T17 | `ios.onboarding.passcode.title`, `ios.onboarding.passcode.body` | "Open Settings". "Try again" runs T20. |
| `waitingForICloud` (first 30 s) | T4 | `onboarding.finding.title`, `ios.onboarding.finding.body` | Automatic, per T10. |
| `waitingForICloud` stalled | T10 after 30 s | `error.syncing` / `onboarding.syncing.body`, `ios.onboarding.syncing.body` | "Retry" (T30). Never a way to create a wallet from here. |
| `descriptorConflict` | T5, T11 | `onboarding.conflict.title`, `onboarding.conflict.body` (`ios.onboarding.conflict.body` on iPhone) | "Try again" (T29). **Provisional**, see the question in the session report. |
| `fatalAddressMismatch` | T6, T12, T28 | `error.safetyStop`, `onboarding.paused.body` (`ios.onboarding.paused.body` on iPhone) | None in the app. Every send is refused. Reopening runs the check again. |
| `derivationFailed` | T22 | `onboarding.setup.title`, `onboarding.setup.body` | "Try again" (T23). |
| `saveFailed` | T25 | `onboarding.save.title`, `onboarding.save.body` | "Try again" (T26). If Hiy is closed first the public key is lost from the device; the relay index (D-014) is what would close this gap. |

**Not an error state.** The relay cross-check returning `.unavailable` (no network, a 5xx, a timeout): the machine keeps its state, records `crossCheck = unavailable`, and checks again on the next launch and before a send. It is never treated as a mismatch.

## Who runs what

- `RP_ID` and `TEAM_ID` are blank in this session, so the platform passkey code is built but has not run (see the session report). The software signer drives the whole flow in tests and behind a debug flag in the simulator build.

## Error code evidence (iOS 17+)

Which `ASAuthorizationError` means "iCloud Keychain is off" and "no device passcode". Read from the iPhoneOS 27.2 SDK headers on this Mac (`AuthenticationServices/ASAuthorizationError.h`, `ASAuthorizationController.h`, `LocalAuthentication/LAError.h`). **Nothing below was reproduced on a device**: no device build was possible (RP_ID and TEAM_ID blank, 0 signing identities), and there is no simulator runtime.

| Question | What the header says (verified by reading) | Mapping in code | Status |
|---|---|---|---|
| User closed the passkey sheet | `ASAuthorizationErrorCanceled = 1001` | `userCancelled` | Code VERIFIED in header. That a closed sheet gives 1001 is the documented meaning; **not reproduced**. |
| Device "not set up to create passkeys" | `ASAuthorizationErrorDeviceNotConfiguredForPasskeyCreation = 1010`, "the device is not currently set up to create passkeys", iOS 19 and later | passcode unset → `noPasscode`, else `keychainUnavailable` | Code VERIFIED in header (iOS 19+ only). The header does not say whether iCloud Keychain off produces it. **UNVERIFIED.** |
| iCloud Keychain off, iOS 17 and 18 | Nothing in the headers. Forum reports point to `ASAuthorizationErrorFailed = 1004`, not confirmed | none directly: 1004 with a passcode set becomes `other` (short message, no help screen) | **UNVERIFIED.** The "iCloud Keychain off" help screen is only reachable on iOS 19+ through 1010 until this is reproduced. |
| No device passcode | `LAErrorPasscodeNotSet` exists, so the passcode state can be read directly. Which ASAuthorization error a registration then returns is not documented | any ASAuthorization failure other than cancel, with `LAContext.canEvaluatePolicy(.deviceOwnerAuthentication)` saying `passcodeNotSet` → `noPasscode` | The passcode check is VERIFIED in the header; that registration fails in this case is **UNVERIFIED**. |
| `.preferImmediatelyAvailableCredentials` with no credential | Header: for sign-in, "only be presented if there are credentials immediately available on the local device". `ASAuthorizationErrorNotInteractive = 1005` exists (iOS 15+). The header does not say which error is returned | 1005 → `none`; 1001 → `error` (never `none`) | **UNVERIFIED.** |

**Consequence for the duplicate-wallet risk.** If the real probe returns 1001 when no passkey exists (a likely outcome), the probe cannot tell "none" from "the user closed the sheet", so it reports `error`, and the machine then offers to create. That cannot create a second wallet while a passkey exists and is syncing, because a synced passkey is found by the same call; but a user who cancels the probe sheet and then creates a wallet while an existing one has not yet synced would get a second wallet. Mitigation in the machine today: a descriptor already on the device skips the probe (T1), and registration uses `.preferImmediatelyAvailableCredentials`. Real fix needs the device run. It is in the session's QUESTIONS.
