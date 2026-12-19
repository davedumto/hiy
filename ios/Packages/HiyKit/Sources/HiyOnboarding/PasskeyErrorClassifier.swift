import Foundation

/// Turns an `ASAuthorizationError` into what the onboarding flow needs to know, as a pure function so it
/// is tested without a device. Raw codes, not the SDK's enum, because `deviceNotConfiguredForPasskeyCreation`
/// (1010) exists only in newer SDKs and this file must compile against all of them.
///
/// Evidence for each mapping, and what is NOT verified, is in docs/flows/onboarding.md ("Error code evidence").
public enum PasskeyErrorClassifier {
    /// `ASAuthorizationError.h`, iPhoneOS 27.2 SDK.
    public enum Code {
        public static let unknown = 1000
        public static let canceled = 1001
        public static let invalidResponse = 1002
        public static let notHandled = 1003
        public static let failed = 1004
        public static let notInteractive = 1005
        public static let matchedExcludedCredential = 1006
        /// "The device is not currently set up to create passkeys." iOS 19 and later (per the header).
        public static let deviceNotConfiguredForPasskeyCreation = 1010
    }

    /// - Parameters:
    ///   - inAuthorizationDomain: the error is in `ASAuthorizationErrorDomain`.
    ///   - isPasscodeSet: asked only when the code alone cannot tell; `LAContext` reports `passcodeNotSet`.
    public static func classifyRegistration(
        inAuthorizationDomain: Bool, code: Int, detail: String, isPasscodeSet: () -> Bool
    ) -> RegistrationFailure {
        guard inAuthorizationDomain else { return .other(detail) }
        switch code {
        case Code.canceled:
            return .userCancelled
        case Code.deviceNotConfiguredForPasskeyCreation:
            // The header does not say why the device is not set up. Without a passcode no passkey can exist;
            // with one, the remaining reason is iCloud Keychain.
            return isPasscodeSet() ? .keychainUnavailable : .noPasscode
        default:
            // A failure with a code that is not documented: a missing passcode is still a missing passcode.
            return isPasscodeSet() ? .other("\(code): \(detail)") : .noPasscode
        }
    }

    /// `.notInteractive` is the system saying it would have needed to show UI: no credential is immediately
    /// available. `.canceled` cannot be told apart from the user closing the sheet, so it is an `error`, not `none`.
    public static func classifyProbe(inAuthorizationDomain: Bool, code: Int, detail: String) -> ProbeResult {
        guard inAuthorizationDomain else { return .error(detail) }
        switch code {
        case Code.notInteractive: return .none
        case Code.canceled: return .error("canceled: no credential available, or the user closed the sheet")
        default: return .error("\(code): \(detail)")
        }
    }
}
