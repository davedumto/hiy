import HiyCore
import HiyStellar
import XCTest
@testable import HiyMacUI

/// The repository against a scripted relay that answers with the shared relay-v2 samples: real authorization entries, so
/// the escrow guard, the digest and the passkey all run for real. Only the HTTP is replaced.
final class RelayPaymentsRepositoryTests: XCTestCase {
    private let claimKey = "POST /v1/drops/prepare"

    private func rig(_ script: [String: [ScriptedTransport.Reply]] = [:]) throws -> EscrowRig {
        try EscrowRig(transport: ScriptedTransport(script))
    }

    // MARK: Listing

    func testListsThePaymentsOfTheAccount() async throws {
        let sample = try RelaySample("drops-list")
        let r = try rig(["GET /v1/drops": [sample.replying()]])
        let payments = try await r.repository().payments(for: EscrowRig.sender)
        XCTAssertEqual(payments.count, 3)
        let requests = await r.transport.requests
        XCTAssertEqual(requests.first?.url?.query, "account=\(EscrowRig.sender.string)")
    }

    func testAnOfflineListingThrowsAndTheCallerKeepsWhatItHad() async throws {
        let r = try EscrowRig(transport: ScriptedTransport(failing: URLError(.notConnectedToInternet)))
        do {
            _ = try await r.repository().payments(for: EscrowRig.sender)
            XCTFail("a failed read returned a list")
        } catch {}
    }

    // MARK: Accepting and declining with the wallet's passkey

    func testAcceptPreparesChecksSignsAndSubmitsAClaim() async throws {
        let log = SponsorshipLog()
        let r = try rig([
            claimKey: [try RelaySample("prepare-claim").replying()],
            "POST /v1/drops/submit": [try RelaySample("claim-attested").replying()],
        ])
        let relayer = HiyRelayerClient(relay: r.relay, log: log)
        try await r.repository(relayer: relayer).settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)

        let prepare = try await r.transport.firstBody(for: claimKey)
        XCTAssertEqual(prepare["kind"] as? String, "claim")
        XCTAssertEqual(prepare["account"] as? String, EscrowRig.recipient.string)
        XCTAssertEqual(prepare["dropId"] as? String, EscrowRig.dropID.hex)
        XCTAssertEqual(prepare["idempotencyKey"] as? String, "settle-claim-\(EscrowRig.dropID.hex)")

        let submit = try await r.transport.firstBody(for: "POST /v1/drops/submit")
        let prepared = try RelaySample("prepare-claim").responseObject["authEntryXdr"] as? String
        XCTAssertNotEqual(submit["signedAuthEntryXdr"] as? String, prepared, "the entry was signed before it was sent")
        let sponsored = await log.entries
        XCTAssertEqual(sponsored.map(\.kind), [.claim], "the transaction the relayer paid for is logged")
        XCTAssertEqual(sponsored.first?.dropID, EscrowRig.dropID)
    }

    /// A wallet that has only ever received money is not on chain yet; the relay settles only for deployed accounts, so the
    /// repository deploys it first. Found on testnet: without this the first accept answered `policy_denied`.
    func testAcceptDeploysAWalletThatHasOnlyReceivedFirst() async throws {
        let deployed = try JSONSerialization.data(withJSONObject: ["address": EscrowRig.recipient.string])
        let r = try rig([
            "POST /v1/accounts/deploy": [.init(status: 200, body: deployed)],
            claimKey: [try RelaySample("prepare-claim").replying()],
            "POST /v1/drops/submit": [try RelaySample("claim-attested").replying()],
        ])
        let identity = RelaySendService.WalletIdentity(credentialID: Data([9, 9, 9, 9]), publicKey65: Data(repeating: 4, count: 65))
        try await r.repository(identity: identity).settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)

        let order = await r.transport.requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" }
        XCTAssertEqual(order.first, "POST /v1/accounts/deploy", "deploy comes before the first escrow call")
        XCTAssertTrue(order.contains(claimKey))
        let deploy = try await r.transport.firstBody(for: "POST /v1/accounts/deploy")
        XCTAssertEqual(deploy["idempotencyKey"] as? String, "deploy-09090909")
    }

    func testDeclineSendsADeclineWithItsOwnKey() async throws {
        let r = try rig([
            claimKey: [try RelaySample("prepare-claim").replying()],
            "POST /v1/drops/submit": [try RelaySample("claim-attested").replying()],
        ])
        // The guard checks the entry against the intent: a claim entry is not a decline, so a decline is refused before signing.
        do {
            try await r.repository().settle(.decline, dropID: EscrowRig.dropID, as: EscrowRig.recipient)
            XCTFail("a claim entry was signed as a decline")
        } catch {
            XCTAssertEqual(error.reason, .signingFailed)
        }
        let prepare = try await r.transport.firstBody(for: claimKey)
        XCTAssertEqual(prepare["kind"] as? String, "decline")
        XCTAssertEqual(prepare["idempotencyKey"] as? String, "settle-decline-\(EscrowRig.dropID.hex)")
        let submitted = await r.transport.bodies(for: "POST /v1/drops/submit")
        XCTAssertTrue(submitted.isEmpty, "nothing reaches the relay's submit when the guard refuses")
    }

    func testAnEntryForAnotherDropIsNeverSigned() async throws {
        // The relay answers a claim for drop A with the entry of drop B. The passkey must never be asked.
        let r = try rig([claimKey: [try RelaySample("prepare-claim").replying()]])
        let other = try DropID(hex: String(repeating: "ab", count: 32))
        do {
            try await r.repository().settle(.accept, dropID: other, as: EscrowRig.recipient)
            XCTFail("an entry for another drop was signed")
        } catch {
            XCTAssertEqual(error.reason, .signingFailed)
            XCTAssertEqual(error.message, "Hiy stopped this payment because it didn't match what you approved. Nothing was sent.")
        }
        let submitted = await r.transport.bodies(for: "POST /v1/drops/submit")
        XCTAssertTrue(submitted.isEmpty)
    }

    func testAnExpiredPaymentSaysSoAndNothingIsSigned() async throws {
        let r = try rig([claimKey: [RelaySample.error(status: 410, code: "expired", message: "the drop has expired")]])
        do {
            try await r.repository().settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)
            XCTFail("an expired payment was accepted")
        } catch {
            XCTAssertEqual(error.message, "This payment expired. The money went back to the sender.")
        }
        let paths = await r.transport.paths()
        XCTAssertEqual(paths, [claimKey])
    }

    func testAnAlreadySettledPaymentSaysSo() async throws {
        let r = try rig([
            claimKey: [RelaySample.error(status: 409, code: "conflict", message: "the drop is already claimed")],
            "GET /v1/drops/\(EscrowRig.dropID.hex)": [try Self.dropReply(state: "claimed")],
        ])
        do {
            try await r.repository().settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)
            XCTFail("a settled payment was accepted again")
        } catch {
            XCTAssertEqual(error.message, "This payment was already settled.")
        }
    }

    func testOfflineIsReportedInWordsAndOffersARetry() async throws {
        let r = try EscrowRig(transport: ScriptedTransport(failing: URLError(.notConnectedToInternet)))
        do {
            try await r.repository().settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)
            XCTFail("accepted while offline")
        } catch {
            XCTAssertEqual(error.reason, .offline)
            XCTAssertEqual(error.message, "You're offline. Try to accept again when you're back.")
        }
    }

    func testAPendingTransactionIsFollowedUntilItIsFinal() async throws {
        let pending = try JSONSerialization.data(withJSONObject: ["txHash": String(repeating: "a", count: 64), "status": "pending"])
        let status = try JSONSerialization.data(withJSONObject: [
            "preparedId": "prep_01J2ESCROWCLAIM00000000001", "status": "success", "txHash": String(repeating: "a", count: 64),
        ])
        let r = try rig([
            claimKey: [try RelaySample("prepare-claim").replying()],
            "POST /v1/drops/submit": [.init(body: pending)],
            "GET /v1/drops/prepared/prep_01J2ESCROWCLAIM00000000001": [.init(body: status)],
        ])
        try await r.repository().settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)
        let paths = await r.transport.paths()
        XCTAssertEqual(paths.last, "GET /v1/drops/prepared/prep_01J2ESCROWCLAIM00000000001")
    }

    func testATransactionThatFailsOnChainIsAFailureNotASuccess() async throws {
        let pending = try JSONSerialization.data(withJSONObject: ["txHash": String(repeating: "a", count: 64), "status": "pending"])
        let status = try JSONSerialization.data(withJSONObject: [
            "preparedId": "prep_01J2ESCROWCLAIM00000000001", "status": "failed", "txHash": String(repeating: "a", count: 64),
            "failure": ["code": "transaction_failed", "message": "the escrow rejected the call"],
        ])
        let r = try rig([
            claimKey: [try RelaySample("prepare-claim").replying()],
            "POST /v1/drops/submit": [.init(body: pending)],
            "GET /v1/drops/prepared/prep_01J2ESCROWCLAIM00000000001": [.init(body: status)],
        ])
        do {
            try await r.repository().settle(.accept, dropID: EscrowRig.dropID, as: EscrowRig.recipient)
            XCTFail("a failed transaction was reported as accepted")
        } catch {
            XCTAssertEqual(error.reason, .failedOnChain)
        }
    }

    // MARK: Claiming with the phone code

    func testSettleWithPhoneVerifiesThenSubmitsTheRelaysAttestationWithoutASignature() async throws {
        let log = SponsorshipLog()
        let r = try rig([
            "POST /v1/phone/verify": [try RelaySample("phone-verify").replying()],
            "POST /v1/drops/claim": [try RelaySample("claim-attested").replying()],
        ])
        let relayer = HiyRelayerClient(relay: r.relay, log: log)
        try await r.repository(relayer: relayer).settleWithPhone(
            .accept, dropID: EscrowRig.phoneDropID, phone: "+2348012345678", code: "123456", as: EscrowRig.recipient)

        let verify = try await r.transport.firstBody(for: "POST /v1/phone/verify")
        XCTAssertEqual(verify["code"] as? String, "123456")
        XCTAssertEqual(verify["op"] as? String, "claim")
        let claim = try await r.transport.firstBody(for: "POST /v1/drops/claim")
        let expected = try XCTUnwrap(RelaySample("claim-attested").request)
        XCTAssertEqual(claim["attestation"] as? String, expected["attestation"] as? String)
        XCTAssertEqual(claim["validUntil"] as? Int, expected["validUntil"] as? Int)
        XCTAssertEqual(claim["recipient"] as? String, EscrowRig.recipient.string)
        XCTAssertNil(claim["signedAuthEntryXdr"], "an attested claim carries no user signature")
        let sponsored = await log.entries
        XCTAssertEqual(sponsored.map(\.kind), [.claim])
    }

    func testAWrongCodeIsRefusedInWords() async throws {
        let r = try rig(["POST /v1/phone/verify": [RelaySample.error(status: 403, code: "policy_denied", message: "that code or phone number is not right")]])
        do {
            try await r.repository().settleWithPhone(.accept, dropID: EscrowRig.phoneDropID, phone: "+2348012345678", code: "000000", as: EscrowRig.recipient)
            XCTFail("a wrong code was accepted")
        } catch {
            XCTAssertEqual(error.message, "That code or phone number isn't right for this payment.")
        }
        let paths = await r.transport.paths()
        XCTAssertEqual(paths, ["POST /v1/phone/verify"], "no claim is sent without an attestation")
    }

    func testTooManyWrongCodesSaysToAskForANewOne() async throws {
        let r = try rig(["POST /v1/phone/verify": [RelaySample.error(status: 429, code: "rate_limited")]])
        do {
            try await r.repository().settleWithPhone(.accept, dropID: EscrowRig.phoneDropID, phone: "+2348012345678", code: "000000", as: EscrowRig.recipient)
            XCTFail()
        } catch {
            XCTAssertEqual(error.message, "Too many tries. Ask for a new code.")
        }
    }

    // MARK: Helpers

    static func dropReply(state: String) throws -> ScriptedTransport.Reply {
        let list = try RelaySample("drops-list").responseObject["drops"] as! [[String: Any]]
        var drop = list[1]
        drop["dropId"] = EscrowRig.dropID.hex
        drop["state"] = state
        return .init(body: try JSONSerialization.data(withJSONObject: drop))
    }
}
