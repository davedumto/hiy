import CryptoKit
import HiyCore
import HiyPasskey
import HiyTestSupport
import XCTest
import stellarsdk
@testable import HiyStellar

/// Every field of `docs/vectors/auth-digest.json`, recomputed from its recorded inputs and compared
/// byte for byte. One test per field, named after its path in the JSON, so a failure says which
/// field of the chain broke.
///
/// Not recomputable offline, and therefore not here: `steps.9_rawSignatureRS` (the private key was
/// never recorded and CryptoKit signs non-deterministically: it is verified instead),
/// `inputs.smartAccount`'s derivation from `factorySalt` (needs the verifier contract on chain), the
/// three `onChain` hashes, and the descriptive strings.
final class AuthDigestVectorTests: XCTestCase {
    private var chain: VectorChain!
    private var vector: AuthDigestVector { chain.vector }

    override func setUpWithError() throws { chain = try VectorChain() }

    // MARK: network

    func test_network_passphrase() throws {
        XCTAssertEqual(chain.network.passphrase, try vector.string("network.passphrase"))
    }

    func test_network_networkIdSha256() throws {
        XCTAssertEqual(Data(SHA256.hash(data: Data(chain.network.passphrase.utf8))).hexString, try vector.string("network.networkIdSha256"))
    }

    // MARK: inputs

    func test_inputs_smartAccount() throws {
        let account = try StellarAddress(scAddress: chain.credentials.address)
        XCTAssertEqual(account.string, try vector.string("inputs.smartAccount"))
        XCTAssertEqual(account.kind, .contract)
    }

    func test_inputs_usdcSac_isDerivedFromTheIssuer() throws {
        let issuer = try XCTUnwrap(try? KeyPair(accountId: try vector.string("inputs.usdcIssuer")))
        let asset = try XCTUnwrap(Asset(type: AssetType.ASSET_TYPE_CREDIT_ALPHANUM4, code: "USDC", issuer: issuer))
        XCTAssertEqual(try asset.contractId(network: .testnet), try vector.string("inputs.usdcSac"))
        XCTAssertEqual(chain.network.usdcContract.string, try vector.string("inputs.usdcSac"))
    }

    func test_inputs_credentialId() throws {
        XCTAssertEqual(chain.signer.credentialID.hexString, try vector.string("inputs.credentialId"))
    }

    func test_inputs_publicKey65() throws {
        XCTAssertEqual(chain.signer.publicKey65.hexString, try vector.string("inputs.publicKey65"))
        XCTAssertEqual(chain.signer.publicKey65.count, 65)
    }

    func test_inputs_keyData() throws {
        XCTAssertEqual(chain.signer.keyData.hexString, try vector.string("inputs.keyData"))
    }

    func test_inputs_transfer_from() throws {
        guard case .address(let from) = chain.call.args[0] else { return XCTFail("arg 0 is not an address") }
        XCTAssertEqual(try StellarAddress(scAddress: from).string, try vector.string("inputs.transfer.from"))
    }

    func test_inputs_transfer_to() throws {
        guard case .address(let to) = chain.call.args[1] else { return XCTFail("arg 1 is not an address") }
        XCTAssertEqual(try StellarAddress(scAddress: to).string, try vector.string("inputs.transfer.to"))
    }

    func test_inputs_transfer_amountBaseUnits() throws {
        guard case .i128(let parts) = chain.call.args[2] else { return XCTFail("arg 2 is not an i128") }
        XCTAssertEqual(parts.hi, 0)
        XCTAssertEqual(String(parts.lo), try vector.string("inputs.transfer.amountBaseUnits"))
        XCTAssertEqual(try chain.intent().amount.baseUnits, Int64(parts.lo))
    }

    func test_inputs_transfer_function() throws {
        XCTAssertEqual(chain.call.functionNameString, try vector.string("inputs.transfer.function"))
        XCTAssertEqual(try StellarAddress(scAddress: chain.call.contractAddress), chain.network.usdcContract)
    }

    func test_inputs_contextRuleIds() throws {
        XCTAssertEqual(try vector.ints("inputs.contextRuleIds"), [0])
        XCTAssertEqual(AuthDigest.defaultContextRuleIDs, [0])
    }

    func test_inputs_relyingParty_rpId() throws {
        let rpID = try vector.string("inputs.relyingParty.rpId")
        XCTAssertEqual(chain.assertion.authenticatorData.prefix(32), Data(SHA256.hash(data: Data(rpID.utf8))))
    }

    func test_inputs_relyingParty_origin() throws {
        let client = try JSONSerialization.jsonObject(with: chain.assertion.clientDataJSON) as? [String: String]
        XCTAssertEqual(client?["origin"], try vector.string("inputs.relyingParty.origin"))
    }

    func test_inputs_authenticator_flags() throws {
        XCTAssertEqual(Int(chain.assertion.authenticatorData[32]), try vector.int("inputs.authenticator.flags"))
    }

    func test_inputs_authenticator_signCount() throws {
        let counter = chain.assertion.authenticatorData[33..<37].reduce(0) { $0 << 8 | Int($1) }
        XCTAssertEqual(counter, try vector.int("inputs.authenticator.signCount"))
    }

    // MARK: recordedAuthEntry and expiration

    func test_recordedAuthEntry_xdrRecordedBySimulation() throws {
        XCTAssertEqual(try xdrBytes(chain.recordedEntry).base64, try vector.string("recordedAuthEntry.xdrRecordedBySimulation"))
    }

    func test_recordedAuthEntry_credentialsVersion() throws {
        XCTAssertEqual(CredentialsKind(chain.recordedEntry.credentials), .addressV2)
        XCTAssertEqual(try vector.string("recordedAuthEntry.credentialsVersion"), "v2")
    }

    func test_recordedAuthEntry_nonce() throws {
        XCTAssertEqual(String(chain.credentials.nonce), try vector.string("recordedAuthEntry.nonce"))
    }

    func test_signatureExpirationLedger() throws {
        guard case .addressV2(let signed) = chain.signedEntry.credentials else { return XCTFail("not v2") }
        XCTAssertEqual(Int(signed.signatureExpirationLedger), try vector.int("signatureExpirationLedger"))
    }

    // MARK: steps

    func test_steps_1_hostSignaturePreimageXdr() throws {
        XCTAssertEqual(chain.digest.hostPreimage.base64, try vector.string("steps.1_hostSignaturePreimageXdr"))
    }

    func test_steps_2_hostSignaturePayload() throws {
        XCTAssertEqual(chain.digest.hostPayload.hexString, try vector.string("steps.2_hostSignaturePayload"))
    }

    func test_steps_3_authDigestPreimageXdr() throws {
        XCTAssertEqual(chain.digest.preimage.base64, try vector.string("steps.3_authDigestPreimageXdr"))
    }

    func test_steps_4_authDigest() throws {
        XCTAssertEqual(chain.digest.digest.hexString, try vector.string("steps.4_authDigest"))
    }

    func test_steps_5_challenge() throws {
        XCTAssertEqual(chain.digest.challenge, try vector.string("steps.5_challenge"))
        XCTAssertEqual(chain.digest.challenge.count, 43)
    }

    func test_steps_6_authenticatorData() throws {
        XCTAssertEqual(chain.assertion.authenticatorData.hexString, try vector.string("steps.6_authenticatorData"))
        XCTAssertEqual(chain.assertion.authenticatorData.count, 37)
    }

    func test_steps_7_clientDataJSON() throws {
        XCTAssertEqual(String(decoding: chain.assertion.clientDataJSON, as: UTF8.self), try vector.string("steps.7_clientDataJSON"))
        XCTAssertEqual(
            WebAuthnVerifier.parseClientData(chain.assertion.clientDataJSON)?.challenge, chain.digest.challenge,
            "the recorded clientDataJSON carries the challenge this engine computes")
    }

    func test_steps_8_signedMessage() throws {
        let message = chain.assertion.authenticatorData + Data(SHA256.hash(data: chain.assertion.clientDataJSON))
        XCTAssertEqual(message.hexString, try vector.string("steps.8_signedMessage"))
    }

    /// Verified, not recomputed: the vector's private key was not recorded.
    func test_steps_9_rawSignatureRS_verifiesAgainstTheRecordedKey() throws {
        XCTAssertEqual(chain.assertion.signature.hexString, try vector.string("steps.9_rawSignatureRS"))
        XCTAssertTrue(try P256Signature.isLowS(raw: chain.assertion.signature))
        XCTAssertTrue(WebAuthnVerifier.isValid(
            rawSignature: chain.assertion.signature, publicKey65: chain.signer.publicKey65,
            authenticatorData: chain.assertion.authenticatorData, clientDataJSON: chain.assertion.clientDataJSON))
        XCTAssertEqual(
            OZVerifierRules.violations(
                authenticatorData: chain.assertion.authenticatorData, clientDataJSON: chain.assertion.clientDataJSON,
                challengeDigest: chain.digest.digest),
            [])
    }

    func test_steps_10_webAuthnSigDataXdr() throws {
        XCTAssertEqual(try WebAuthnSigData.xdr(chain.assertion).base64, try vector.string("steps.10_webAuthnSigDataXdr"))
    }

    func test_steps_11_authPayloadXdr() throws {
        XCTAssertEqual(try xdrBytes(chain.authPayload).base64, try vector.string("steps.11_authPayloadXdr"))
        XCTAssertEqual(try AuthPayload.xdr(signer: chain.signer, assertion: chain.assertion).base64, try vector.string("steps.11_authPayloadXdr"))
    }

    func test_steps_12_signedAuthEntryXdr() throws {
        XCTAssertEqual(try xdrBytes(chain.signedEntry).base64, try vector.string("steps.12_signedAuthEntryXdr"))
    }
}
