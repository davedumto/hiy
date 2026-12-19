import HiyCore
import HiyStellar
import XCTest
@testable import HiyMacUI

/// `RelaySendService` against the scripted relay: the escrow route (a phone number, a Hiy account) and the plain transfer.
final class RelaySendServiceTests: XCTestCase {
    private let prepare = "POST /v1/claims/prepare"
    private let submit = "POST /v1/claims/submit"
    private let deploy = "POST /v1/accounts/deploy"
    private let claimURL = "GET /v1/claims/\(EscrowRig.claimID.hex)"

    private func hiy(route: HiyRoute) -> OutgoingHiy {
        OutgoingHiy(from: EscrowRig.sender, route: route, amount: try! USDCAmount(parsing: "2.5"), reason: "Dinner on Friday", claimID: EscrowRig.claimID)
    }

    private func service(_ rig: EscrowRig, log: SponsorshipLog = SponsorshipLog()) -> RelaySendService {
        RelaySendService(
            relay: rig.relay, signer: rig.signer, account: .init(credentialID: Data([9, 9, 9, 9]), publicKey65: Data(repeating: 4, count: 65)),
            relayer: HiyRelayerClient(relay: rig.relay, log: log), pollAttempts: 2, pollDelay: .milliseconds(1))
    }

    private func script(extra: [String: [ScriptedTransport.Reply]] = [:]) throws -> [String: [ScriptedTransport.Reply]] {
        let claim = try RelayHiysRepositoryTests.claimReply(state: "open")
        return [
            deploy: [try RelaySample("deploy", directory: "relay-v1").replying()],
            prepare: [try RelaySample("prepare-create").replying()],
            submit: [try RelaySample("submit").replying()],
            claimURL: [claim],
        ].merging(extra) { _, new in new }
    }

    func testAPhoneHiyLocksTheMoneyInTheEscrowAndReturnsTheContractsExpiry() async throws {
        let log = SponsorshipLog()
        let rig = try EscrowRig(transport: ScriptedTransport(try script()))
        let receipt = try await service(rig, log: log).send(hiy(route: .phone("+2348012345678")), idempotencyKey: "key-1")

        XCTAssertTrue(receipt.confirmed)
        XCTAssertEqual(receipt.txHash, try RelaySample("submit").responseObject["txHash"] as? String)
        // The relay's list stored the contract's own expiry: the card counts down to that, not to a guess.
        XCTAssertEqual(receipt.expiresAt, Date(timeIntervalSince1970: 1_797_633_000))

        let body = try await rig.transport.firstBody(for: prepare)
        XCTAssertEqual(body["kind"] as? String, "create")
        XCTAssertEqual(body["account"] as? String, EscrowRig.sender.string)
        XCTAssertEqual(body["claimId"] as? String, EscrowRig.claimID.hex)
        XCTAssertEqual(body["amount"] as? String, "25000000")
        XCTAssertEqual(body["phone"] as? String, "+2348012345678")
        XCTAssertNil(body["recipient"], "a phone hiy names no recipient account")
        XCTAssertEqual(body["reason"] as? String, "Dinner on Friday")
        XCTAssertEqual(body["idempotencyKey"] as? String, "key-1")
        let sponsored = await log.entries
        XCTAssertEqual(sponsored.map(\.kind), [.create], "the relayer paid for it, and the log says so")
        XCTAssertEqual(sponsored.first?.claimID, EscrowRig.claimID)
    }

    func testAHiyToAHiyAccountIsADirectTransferWithItsNoteAndNoEscrow() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport([
            deploy: [try RelaySample("deploy", directory: "relay-v1").replying()],
            "POST /v1/hiys/prepare": [try RelaySample("prepare", directory: "relay-v1").replying()],
        ]))
        do {
            _ = try await service(rig).send(hiy(route: .hiyAccount(EscrowRig.recipient)), idempotencyKey: "key-2")
        } catch {
            // The v1 sample entry is for a different transfer, so the guard refuses it. What matters is where the call went.
        }
        let paths = await rig.transport.paths()
        XCTAssertTrue(paths.contains("POST /v1/hiys/prepare"))
        XCTAssertFalse(paths.contains { $0.contains("/v1/claims") }, "a Hiy user's hiy never touches the escrow (W1)")
        let body = try await rig.transport.firstBody(for: "POST /v1/hiys/prepare")
        XCTAssertEqual(body["to"] as? String, EscrowRig.recipient.string)
        XCTAssertEqual(body["reason"] as? String, "Dinner on Friday", "the note travels with the hiy")
        XCTAssertNil(body["phone"])
        XCTAssertNil(body["recipient"])
    }

    func testAnEntryForAnotherAmountIsNeverSigned() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script()))
        let bigger = OutgoingHiy(
            from: EscrowRig.sender, route: .phone("+2348012345678"), amount: try USDCAmount(parsing: "250"), reason: "Dinner on Friday", claimID: EscrowRig.claimID)
        do {
            _ = try await service(rig).send(bigger, idempotencyKey: "key-3")
            XCTFail("signed an entry for a different amount")
        } catch {
            XCTAssertEqual(error.reason, .signingFailed)
        }
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty)
    }

    func testAnEarlierAttemptThatLandedIsASuccessNotASecondHiy() async throws {
        // The first answer was lost; the retry finds the claim already exists. The contract holds the money: report success.
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 409, code: "conflict", message: "a claim with this claimId already exists")],
            claimURL: [try Self.claimReply(amount: "25000000")],
        ])))
        let receipt = try await service(rig).send(hiy(route: .phone("+2348012345678")), idempotencyKey: "key-4")
        XCTAssertTrue(receipt.confirmed)
        XCTAssertNotNil(receipt.expiresAt)
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty, "nothing is signed or submitted a second time")
    }

    func testAConflictForADifferentHiyIsAFailure() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 409, code: "conflict", message: "a claim with this claimId already exists")],
            claimURL: [try Self.claimReply(amount: "99999999")],
        ])))
        do {
            _ = try await service(rig).send(hiy(route: .phone("+2348012345678")), idempotencyKey: "key-5")
            XCTFail("another hiy's claim was reported as this one")
        } catch {
            XCTAssertEqual(error.reason, .closedByRelay)
        }
    }

    func testAPhoneHiyOnARelayWithoutAnAttesterIsRefusedInWords() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 503, code: "unavailable", message: "phone hiys are off")],
        ])))
        do {
            _ = try await service(rig).send(hiy(route: .phone("+2348012345678")), idempotencyKey: "key-6")
            XCTFail()
        } catch {
            XCTAssertEqual(error.message, "This kind of hiy isn't available right now. Try again later.")
            XCTAssertFalse(error.needsNewIdempotencyKey)
        }
    }

    func testAnOverdraftIsReportedAsNotEnoughMoneyAndLocksNothing() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 422, code: "simulation_failed", message: "simulation failed")],
        ])))
        do {
            _ = try await service(rig).send(hiy(route: .phone("+2348012345678")), idempotencyKey: "key-7")
            XCTFail()
        } catch {
            XCTAssertEqual(error.reason, .insufficientFunds)
        }
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty)
    }

    func testAPastedAddressIsAPlainHiyThatNeverTouchesTheEscrow() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport([
            deploy: [try RelaySample("deploy", directory: "relay-v1").replying()],
            "POST /v1/hiys/prepare": [try RelaySample("prepare", directory: "relay-v1").replying()],
        ]))
        do {
            _ = try await service(rig).send(hiy(route: .address(EscrowRig.recipient)), idempotencyKey: "key-8")
        } catch {
            // The v1 sample entry is for a different transfer: the guard refuses it. What matters is where the call went.
        }
        let paths = await rig.transport.paths()
        XCTAssertTrue(paths.contains("POST /v1/hiys/prepare"))
        XCTAssertFalse(paths.contains { $0.contains("/v1/claims") }, "a pasted address is not an escrow hiy (D-041)")
    }

    static func claimReply(amount: String) throws -> ScriptedTransport.Reply {
        let list = try RelaySample("claims-list").responseObject["claims"] as! [[String: Any]]
        var claim = list[0]
        claim["claimId"] = EscrowRig.claimID.hex
        claim["amount"] = amount
        return .init(body: try JSONSerialization.data(withJSONObject: claim))
    }
}
