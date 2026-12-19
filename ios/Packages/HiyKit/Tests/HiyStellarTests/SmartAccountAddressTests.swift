import CryptoKit
import HiyCore
import HiyTestSupport
import XCTest
@testable import HiyStellar

/// The address derivation against `docs/vectors/address-derivation.json`: the account the e2e run really
/// deployed, and five fresh passkeys whose address is what the factory's `predict_address` answered on testnet.
final class SmartAccountAddressTests: XCTestCase {
    struct Case {
        let name: String
        let factory: StellarAddress
        let verifier: StellarAddress
        let salt: UInt32
        let credentialID: Data
        let publicKey65: Data
        let expected: StellarAddress
    }

    private func loadVector() throws -> (passphrase: String, cases: [Case]) {
        let data = try Data(contentsOf: RepoFiles.repoFile("docs/vectors/address-derivation.json"))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let passphrase = try XCTUnwrap((root["network"] as? [String: Any])?["passphrase"] as? String)
        let rawCases = try XCTUnwrap(root["cases"] as? [[String: Any]])
        let cases = try rawCases.map { raw -> Case in
            func text(_ key: String) throws -> String { try XCTUnwrap(raw[key] as? String, key) }
            return Case(
                name: try text("name"),
                factory: try StellarAddress(try text("factory"), expecting: .contract),
                verifier: try StellarAddress(try text("verifier"), expecting: .contract),
                salt: UInt32(try XCTUnwrap(raw["salt"] as? Int, "salt")),
                credentialID: try Data(hexString: try text("credentialId")),
                publicKey65: try Data(hexString: try text("publicKey65")),
                expected: try StellarAddress(try text("expectedAddress"), expecting: .contract))
        }
        return (passphrase, cases)
    }

    func testTheVectorHasTheGoldenCaseAndFreshPasskeysOfDifferentCredentialIDLengths() throws {
        let (_, cases) = try loadVector()
        XCTAssertEqual(cases.count, 6)
        XCTAssertEqual(cases.first?.name, "golden-e2e")
        XCTAssertEqual(Set(cases.dropFirst().map(\.credentialID.count)), [1, 16, 32, 64, 191])
        XCTAssertEqual(Set(cases.dropFirst().map(\.salt)), [0], "the relay's salt")
        XCTAssertEqual(Set(cases.map(\.expected.string)).count, cases.count, "no two cases share an address")
    }

    func testEveryCaseDerivesTheExpectedAddressByteForByte() throws {
        let (passphrase, cases) = try loadVector()
        for c in cases {
            let signer = try WebAuthnSigner(verifier: c.verifier, publicKey65: c.publicKey65, credentialID: c.credentialID)
            let derived = try SmartAccountAddress.derive(passphrase: passphrase, factory: c.factory, signer: signer, salt: c.salt)
            XCTAssertEqual(derived.string, c.expected.string, c.name)
            XCTAssertEqual(derived.payload, c.expected.payload, "\(c.name): the 32 contract-id bytes")
            XCTAssertEqual(derived.kind, .contract, c.name)
        }
    }

    func testTheGoldenCaseIsTheAccountInTheAuthDigestVector() throws {
        let vector = try AuthDigestVector()
        let (_, cases) = try loadVector()
        let golden = try XCTUnwrap(cases.first { $0.name == "golden-e2e" })
        XCTAssertEqual(golden.expected.string, try vector.string("inputs.smartAccount"))
        XCTAssertEqual(golden.factory.string, try vector.string("inputs.factoryContract"))
        XCTAssertEqual(golden.verifier.string, try vector.string("inputs.verifierContract"))
        XCTAssertEqual(golden.credentialID.hexString, try vector.string("inputs.credentialId"))
        XCTAssertEqual(golden.publicKey65.hexString, try vector.string("inputs.publicKey65"))
        XCTAssertEqual(Int(golden.salt), try vector.int("inputs.factorySalt"))
        XCTAssertNotEqual(golden.salt, 0, "the golden account used a non-zero salt, so the salt is really an input")
    }

    func testTheBundledTestnetConfigReproducesTheLiveCases() throws {
        let (_, cases) = try loadVector()
        let network = try NetworkConfig.bundledTestnet()
        for c in cases where c.salt == SmartAccountAddress.relaySalt {
            XCTAssertEqual(c.factory, network.accountFactory, c.name)
            XCTAssertEqual(c.verifier, network.webauthnVerifier, c.name)
            let derived = try SmartAccountAddress.derive(network: network, publicKey65: c.publicKey65, credentialID: c.credentialID)
            XCTAssertEqual(derived.string, c.expected.string, c.name)
        }
    }

    func testTheChainSaltIsA32ByteHashOfTheSaltData() throws {
        let (_, cases) = try loadVector()
        let c = try XCTUnwrap(cases.first)
        let signer = try WebAuthnSigner(verifier: c.verifier, publicKey65: c.publicKey65, credentialID: c.credentialID)
        let salt = try SmartAccountAddress.chainSalt(signer: signer, salt: c.salt)
        XCTAssertEqual(salt.count, 32)
        XCTAssertNotEqual(salt, try SmartAccountAddress.chainSalt(signer: signer, salt: c.salt + 1))
    }

    func testEveryInputChangesTheAddress() throws {
        let (passphrase, cases) = try loadVector()
        let c = try XCTUnwrap(cases.first { $0.name == "live-salt-0-credential-16-bytes" })
        let other = try XCTUnwrap(cases.first { $0.name == "live-salt-0-credential-32-bytes" })
        func derive(
            passphrase: String = passphrase, factory: StellarAddress = c.factory, verifier: StellarAddress = c.verifier,
            publicKey: Data = c.publicKey65, credentialID: Data = c.credentialID, salt: UInt32 = c.salt
        ) throws -> String {
            let signer = try WebAuthnSigner(verifier: verifier, publicKey65: publicKey, credentialID: credentialID)
            return try SmartAccountAddress.derive(passphrase: passphrase, factory: factory, signer: signer, salt: salt).string
        }
        let reference = try derive()
        XCTAssertEqual(reference, c.expected.string)
        XCTAssertNotEqual(try derive(salt: 1), reference, "salt")
        XCTAssertNotEqual(try derive(salt: UInt32.max), reference, "salt, largest value")
        XCTAssertNotEqual(try derive(credentialID: c.credentialID + [0]), reference, "credential id")
        XCTAssertNotEqual(try derive(publicKey: other.publicKey65), reference, "public key")
        XCTAssertNotEqual(try derive(verifier: other.factory), reference, "verifier")
        XCTAssertNotEqual(try derive(factory: c.verifier), reference, "factory")
        XCTAssertNotEqual(try derive(passphrase: "Public Global Stellar Network ; September 2015"), reference, "network")
    }

    func testInvalidInputsAreRefusedBeforeAnythingIsHashed() throws {
        let (passphrase, cases) = try loadVector()
        let c = try XCTUnwrap(cases.first)
        let signer = try WebAuthnSigner(verifier: c.verifier, publicKey65: c.publicKey65, credentialID: c.credentialID)
        let account = try StellarAddress(kind: .account, payload: Data(repeating: 9, count: 32))
        XCTAssertThrowsError(try SmartAccountAddress.derive(passphrase: passphrase, factory: account, signer: signer)) {
            XCTAssertEqual($0 as? SmartAccountAddressError, .factoryNotContract)
        }
        let network = try NetworkConfig.bundledTestnet()
        XCTAssertThrowsError(try SmartAccountAddress.derive(network: network, publicKey65: c.publicKey65.dropLast(), credentialID: c.credentialID)) {
            XCTAssertEqual($0 as? WebAuthnSignerError, .publicKeyLength(64))
        }
        XCTAssertThrowsError(try SmartAccountAddress.derive(network: network, publicKey65: c.publicKey65, credentialID: Data())) {
            XCTAssertEqual($0 as? WebAuthnSignerError, .emptyCredentialID)
        }
        XCTAssertThrowsError(try SmartAccountAddress.derive(network: network, publicKey65: c.publicKey65, credentialID: Data(repeating: 1, count: 192))) {
            XCTAssertEqual($0 as? WebAuthnSignerError, .keyDataTooLong(257))
        }
    }

    func testTheSameInputsAlwaysGiveTheSameAddress() throws {
        let (_, cases) = try loadVector()
        let c = try XCTUnwrap(cases.last)
        let network = try NetworkConfig.bundledTestnet()
        let a = try SmartAccountAddress.derive(network: network, publicKey65: c.publicKey65, credentialID: c.credentialID)
        let b = try SmartAccountAddress.derive(network: network, publicKey65: c.publicKey65, credentialID: c.credentialID)
        XCTAssertEqual(a, b)
    }
}
