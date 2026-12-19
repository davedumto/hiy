import Foundation

enum PasskeyConfig {
    /// Relying-party ID for the passkey spike.
    ///
    /// Deliberately `nil`. SPEC 2.3 proposes `hiy.app`, but the spike brief says to use it only if
    /// we control that domain, and that is not confirmed (see docs/spikes/B-passkey-ios.md).
    /// To enable the spike set this to a domain we control, add the matching
    /// `webcredentials:<domain>` Associated Domains entitlement, and serve the
    /// apple-app-site-association file from `https://<domain>/.well-known/`.
    static let rpID: String? = nil
}
