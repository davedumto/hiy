import CryptoKit
import HiyCore
import HiyPasskey
import XCTest
@testable import HiyStellar

/// The wallet's signed requests (D-064) and the tag and faucet calls, against the shapes the TypeScript relay accepts.
final class TagsAndSignedRequestTests: XCTestCase {
    private let wallet = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x42, count: 32))
    private let other = try! StellarAddress(kind: .contract, payload: Data(repeating: 0x43, count: 32))
    private let base = URL(string: "https://relay.example")!
    private let credential = Data([1, 2, 3, 4])

    private func relay(_ transport: MockTransport) throws -> RelayClient {
        RelayClient(baseURL: base, network: try NetworkConfig.bundledTestnet(), transport: transport)
    }

    private func signer(now: Date = Date(timeIntervalSince1970: 1_800_000_000)) throws -> (RequestSigner, P256.Signing.PrivateKey) {
        let key = P256.Signing.PrivateKey()
        let passkey = try SoftwarePasskeySigner(privateKey: key, credentialID: credential, rpID: "rp.hiy.invalid", origin: "https://rp.hiy.invalid")
        return (RequestSigner(address: wallet, credentialID: credential, publicKey65: key.publicKey.x963Representation, passkey: passkey, now: { now }), key)
    }

    // MARK: The signed text

    func testTheMessageHasTheDomainTheActionTheAddressTheTagTheNonceAndTheExpiry() {
        let text = signedMessage(action: .tagReserve, address: wallet, subject: "kemi", nonce: "ab12", expiresAt: 1_800_000_120)
        XCTAssertEqual(text, ["hiy-signed-v1", "tag.reserve", wallet.string, "kemi", "ab12", "1800000120"].joined(separator: "\n"))
    }

    func testEveryPartChangesTheMessage() {
        let base = signedMessage(action: .tagReserve, address: wallet, subject: "kemi", nonce: "n", expiresAt: 5)
        XCTAssertNotEqual(base, signedMessage(action: .tagChange, address: wallet, subject: "kemi", nonce: "n", expiresAt: 5))
        XCTAssertNotEqual(base, signedMessage(action: .tagReserve, address: other, subject: "kemi", nonce: "n", expiresAt: 5))
        XCTAssertNotEqual(base, signedMessage(action: .tagReserve, address: wallet, subject: "ama", nonce: "n", expiresAt: 5))
        XCTAssertNotEqual(base, signedMessage(action: .tagReserve, address: wallet, subject: "kemi", nonce: "m", expiresAt: 5))
        XCTAssertNotEqual(base, signedMessage(action: .tagReserve, address: wallet, subject: "kemi", nonce: "n", expiresAt: 6))
    }

    // MARK: Signing

    func testTheSignatureCoversTheHashOfTheMessageAndVerifiesWithTheWalletKey() async throws {
        let (signer, key) = try signer()
        let fields = try await signer.sign(.tagReserve, subject: "kemi")
        XCTAssertEqual(fields.address, wallet.string)
        XCTAssertEqual(fields.expiresAt, 1_800_000_120, "two minutes from now")
        XCTAssertEqual(fields.nonce.count, 24)
        XCTAssertEqual(fields.credentialId, "01020304")
        XCTAssertEqual(fields.publicKey, key.publicKey.x963Representation.map { String(format: "%02x", $0) }.joined())

        let message = signedMessage(action: .tagReserve, address: wallet, subject: "kemi", nonce: fields.nonce, expiresAt: fields.expiresAt)
        let challenge = Data(SHA256.hash(data: Data(message.utf8)))
        let clientData = try XCTUnwrap(Data(base64Encoded: fields.assertion.clientDataJson))
        let parsed = try XCTUnwrap(WebAuthnVerifier.parseClientData(clientData))
        XCTAssertEqual(parsed.type, "webauthn.get")
        XCTAssertEqual(parsed.challenge, Base64URL.encode(challenge), "the challenge is the hash of the text")
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: try XCTUnwrap(Data(base64Encoded: fields.assertion.signature)), publicKey65: key.publicKey.x963Representation,
            authenticatorData: try XCTUnwrap(Data(base64Encoded: fields.assertion.authenticatorData)), clientDataJSON: clientData))
    }

    func testEverySignatureHasItsOwnNonce() async throws {
        let (signer, _) = try signer()
        let a = try await signer.sign(.tagReserve, subject: "kemi")
        let b = try await signer.sign(.tagReserve, subject: "kemi")
        XCTAssertNotEqual(a.nonce, b.nonce)
    }

    func testAFailedPasskeyIsAFailedSignature() async throws {
        struct Cancelled: PasskeySigner, Error { func sign(challenge: Data) async throws -> WebAuthnAssertion { throw Cancelled() } }
        let signer = RequestSigner(address: wallet, credentialID: credential, publicKey65: Data(repeating: 4, count: 65), passkey: Cancelled())
        do {
            _ = try await signer.sign(.tagReserve, subject: "kemi")
            XCTFail("signed without the passkey")
        } catch {
            XCTAssertTrue(error is Cancelled)
        }
    }

    // MARK: The rules of a tag

    func testWhatAPersonTypesBecomesATag() {
        XCTAssertEqual(TagRules.normalized("@Kemi_01"), "kemi_01")
        XCTAssertEqual(TagRules.normalized("  ama "), "ama")
        XCTAssertEqual(TagRules.normalized("abc"), "abc")
        XCTAssertEqual(TagRules.normalized(String(repeating: "a", count: 20)), String(repeating: "a", count: 20))
    }

    func testWhatCannotBeATagIsNil() {
        for bad in ["", "@", "ab", String(repeating: "a", count: 21), "has space", "dash-ed", "émile", "dot.s", "@@ama", "ama!", "+2348012345678"] {
            XCTAssertNil(TagRules.normalized(bad), bad)
        }
    }

    // MARK: Calls

    func testLookingUpATagSendsTheExactNameAndReadsTheWallet() async throws {
        let transport = MockTransport([.init(body: Data(#"{"tag":"kemi","address":"\#(wallet.string)"}"#.utf8))])
        let found = try await relay(transport).lookupTag("@Kemi")
        XCTAssertEqual(found, TagRecord(tag: "kemi", address: wallet))
        let requests = await transport.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertEqual(request.url?.path, "/v1/tags/kemi")
    }

    func testAnUnknownTagIsNilAndAnythingThatIsNoTagSendsNothing() async throws {
        let notFound = MockTransport([.init(status: 404, body: Data(#"{"error":{"code":"not_found","message":"nobody has that tag"}}"#.utf8))])
        let none = try await relay(notFound).lookupTag("nobody")
        XCTAssertNil(none)
        let silent = MockTransport()
        let nothing = try await relay(silent).lookupTag("no")
        XCTAssertNil(nothing)
        let sent = await silent.requests.count
        XCTAssertEqual(sent, 0, "a name that cannot be a tag never reaches the relay")
    }

    func testAnOfflineLookupIsAnErrorNotAMissingTag() async throws {
        let transport = MockTransport(failing: URLError(.notConnectedToInternet))
        do {
            _ = try await relay(transport).lookupTag("kemi")
            XCTFail("an offline lookup said there is no such tag")
        } catch {
            XCTAssertTrue(error is RelayError)
        }
    }

    func testAWalletsOwnTag() async throws {
        let some = MockTransport([.init(body: Data(#"{"tag":"kemi"}"#.utf8))])
        let own = try await relay(some).tag(of: wallet)
        XCTAssertEqual(own, "kemi")
        let none = MockTransport([.init(body: Data(#"{"tag":null}"#.utf8))])
        let nothing = try await relay(none).tag(of: wallet)
        XCTAssertNil(nothing)
        let requests = await some.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.url?.query, "address=\(wallet.string)")
    }

    func testReservingATagSendsTheSignedFields() async throws {
        let (signer, _) = try signer()
        let fields = try await signer.sign(.tagReserve, subject: "kemi")
        let transport = MockTransport([.init(body: Data(#"{"tag":"kemi","address":"\#(wallet.string)"}"#.utf8))])
        let record = try await relay(transport).reserveTag("kemi", signed: fields)
        XCTAssertEqual(record.tag, "kemi")
        let requests = await transport.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.url?.path, "/v1/tags/reserve")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["tag", "address", "publicKey", "credentialId", "nonce", "expiresAt", "assertion"])
        XCTAssertEqual(body["tag"] as? String, "kemi")
        XCTAssertEqual(Set((body["assertion"] as? [String: Any] ?? [:]).keys), ["authenticatorData", "clientDataJson", "signature"])
    }

    func testChangingATagUsesTheChangeRoute() async throws {
        let (signer, _) = try signer()
        let fields = try await signer.sign(.tagChange, subject: "ama")
        let transport = MockTransport([.init(body: Data(#"{"tag":"ama","address":"\#(wallet.string)"}"#.utf8))])
        _ = try await relay(transport).changeTag("ama", signed: fields)
        let requests = await transport.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.url?.path, "/v1/tags/change")
    }

    func testATakenTagIsAServerError() async throws {
        let (signer, _) = try signer()
        let fields = try await signer.sign(.tagReserve, subject: "kemi")
        let transport = MockTransport([.init(status: 409, body: Data(#"{"error":{"code":"conflict","message":"that tag is taken"}}"#.utf8))])
        do {
            _ = try await relay(transport).reserveTag("kemi", signed: fields)
            XCTFail("a taken tag was reserved")
        } catch RelayError.server(let status, let code, _, _) {
            XCTAssertEqual(status, 409)
            XCTAssertEqual(code, "conflict")
        }
    }

    func testTheFaucetGrantIsReadInBaseUnits() async throws {
        let hash = String(repeating: "a", count: 64)
        let transport = MockTransport([.init(body: Data(#"{"amount":"200000000","txHash":"\#(hash)"}"#.utf8))])
        let grant = try await relay(transport).requestFaucet(account: wallet)
        XCTAssertEqual(grant.amount.baseUnits, 200_000_000)
        XCTAssertEqual(grant.txHash, hash)
        let requests = await transport.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.url?.path, "/v1/faucet")
    }
}
