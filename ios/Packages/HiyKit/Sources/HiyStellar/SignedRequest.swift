import CryptoKit
import Foundation
import HiyCore
import HiyPasskey

/// What the wallet signs to ask the relay for something that is not money (D-064): reserve or change a tag, open a session.
/// The relay checks the signature against the wallet's own key. Nothing signed this way can move money.
public enum SignedAction: String, Sendable, Equatable {
    case tagReserve = "tag.reserve"
    case tagChange = "tag.change"
    case sessionOpen = "session.open"
}

/// The text the wallet signs: `hiy-signed-v1 \n action \n address \n subject \n nonce \n expiresAt`. The address, the action and the
/// subject (the tag) are inside it, so a signature for one wallet, one action or one tag cannot be used for another.
public func signedMessage(action: SignedAction, address: StellarAddress, subject: String, nonce: String, expiresAt: UInt64) -> String {
    ["hiy-signed-v1", action.rawValue, address.string, subject, nonce, String(expiresAt)].joined(separator: "\n")
}

/// The fields every signed request carries, in the shape the relay reads (`src/server/signedRequest.ts`).
public struct SignedFields: Encodable, Equatable, Sendable {
    public struct Assertion: Encodable, Equatable, Sendable {
        public let authenticatorData: String
        public let clientDataJson: String
        public let signature: String
    }

    public let address: String
    public let publicKey: String
    public let credentialId: String
    public let nonce: String
    public let expiresAt: UInt64
    public let assertion: Assertion
}

/// Signs requests with the wallet's passkey. Each signature asks for Touch ID, like a payment does.
public struct RequestSigner: Sendable {
    /// How long a signature stays valid. The relay accepts at most five minutes.
    public static let lifetime: UInt64 = 120

    private let address: StellarAddress
    private let credentialID: Data
    private let publicKey65: Data
    private let passkey: any PasskeySigner
    private let now: @Sendable () -> Date

    public init(address: StellarAddress, credentialID: Data, publicKey65: Data, passkey: any PasskeySigner, now: @escaping @Sendable () -> Date = { Date() }) {
        self.address = address
        self.credentialID = credentialID
        self.publicKey65 = publicKey65
        self.passkey = passkey
        self.now = now
    }

    public func sign(_ action: SignedAction, subject: String) async throws -> SignedFields {
        var nonceBytes = [UInt8](repeating: 0, count: 12)
        guard SecRandomCopyBytes(kSecRandomDefault, nonceBytes.count, &nonceBytes) == errSecSuccess else { throw RelayError.invalidResponse("no randomness") }
        let nonce = nonceBytes.map { String(format: "%02x", $0) }.joined()
        let expiresAt = UInt64(now().timeIntervalSince1970) + Self.lifetime
        let message = signedMessage(action: action, address: address, subject: subject, nonce: nonce, expiresAt: expiresAt)
        let challenge = Data(SHA256.hash(data: Data(message.utf8)))
        let assertion = try await passkey.sign(challenge: challenge)
        return SignedFields(
            address: address.string, publicKey: publicKey65.map { String(format: "%02x", $0) }.joined(),
            credentialId: credentialID.map { String(format: "%02x", $0) }.joined(), nonce: nonce, expiresAt: expiresAt,
            assertion: .init(
                authenticatorData: assertion.authenticatorData.base64EncodedString(), clientDataJson: assertion.clientDataJSON.base64EncodedString(),
                signature: assertion.signature.base64EncodedString()))
    }
}
