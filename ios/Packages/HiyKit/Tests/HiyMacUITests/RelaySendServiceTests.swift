import HiyCore
import HiyStellar
import XCTest
@testable import HiyMacUI

/// `RelaySendService` against the scripted relay: the escrow route (a phone number, a Hiy account) and the plain transfer.
final class RelaySendServiceTests: XCTestCase {
    private let prepare = "POST /v1/drops/prepare"
    private let submit = "POST /v1/drops/submit"
    private let deploy = "POST /v1/accounts/deploy"
    private let dropURL = "GET /v1/drops/\(EscrowRig.dropID.hex)"

    private func payment(route: PaymentRoute) -> OutgoingPayment {
        OutgoingPayment(from: EscrowRig.sender, route: route, amount: try! USDCAmount(parsing: "2.5"), reason: "Dinner on Friday", dropID: EscrowRig.dropID)
    }

    private func service(_ rig: EscrowRig, log: SponsorshipLog = SponsorshipLog()) -> RelaySendService {
        RelaySendService(
            relay: rig.relay, signer: rig.signer, account: .init(credentialID: Data([9, 9, 9, 9]), publicKey65: Data(repeating: 4, count: 65)),
            relayer: HiyRelayerClient(relay: rig.relay, log: log), pollAttempts: 2, pollDelay: .milliseconds(1))
    }

    private func script(extra: [String: [ScriptedTransport.Reply]] = [:]) throws -> [String: [ScriptedTransport.Reply]] {
        let drop = try RelayPaymentsRepositoryTests.dropReply(state: "open")
        return [
            deploy: [try RelaySample("deploy", directory: "relay-v1").replying()],
            prepare: [try RelaySample("prepare-create").replying()],
            submit: [try RelaySample("submit").replying()],
            dropURL: [drop],
        ].merging(extra) { _, new in new }
    }

    func testAPhonePaymentLocksTheMoneyInTheEscrowAndReturnsTheContractsExpiry() async throws {
        let log = SponsorshipLog()
        let rig = try EscrowRig(transport: ScriptedTransport(try script()))
        let receipt = try await service(rig, log: log).send(payment(route: .phone("+2348012345678")), idempotencyKey: "key-1")

        XCTAssertTrue(receipt.confirmed)
        XCTAssertEqual(receipt.txHash, try RelaySample("submit").responseObject["txHash"] as? String)
        // The relay's list stored the contract's own expiry: the card counts down to that, not to a guess.
        XCTAssertEqual(receipt.expiresAt, Date(timeIntervalSince1970: 1_797_633_000))

        let body = try await rig.transport.firstBody(for: prepare)
        XCTAssertEqual(body["kind"] as? String, "create")
        XCTAssertEqual(body["account"] as? String, EscrowRig.sender.string)
        XCTAssertEqual(body["dropId"] as? String, EscrowRig.dropID.hex)
        XCTAssertEqual(body["amount"] as? String, "25000000")
        XCTAssertEqual(body["phone"] as? String, "+2348012345678")
        XCTAssertNil(body["recipient"], "a phone payment names no recipient account")
        XCTAssertEqual(body["reason"] as? String, "Dinner on Friday")
        XCTAssertEqual(body["idempotencyKey"] as? String, "key-1")
        let sponsored = await log.entries
        XCTAssertEqual(sponsored.map(\.kind), [.create], "the relayer paid for it, and the log says so")
        XCTAssertEqual(sponsored.first?.dropID, EscrowRig.dropID)
    }

    func testAPaymentToAHiyAccountNamesTheRecipientAndSendsNoPhone() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script()))
        // The sample entry was built for a phone drop, so the guard refuses it for a payment that names a recipient:
        // what the relay builds must be what the user asked for.
        do {
            _ = try await service(rig).send(payment(route: .hiyAccount(EscrowRig.recipient)), idempotencyKey: "key-2")
            XCTFail("an entry for a different payment was signed")
        } catch {
            XCTAssertEqual(error.reason, .signingFailed)
        }
        let body = try await rig.transport.firstBody(for: prepare)
        XCTAssertEqual(body["recipient"] as? String, EscrowRig.recipient.string)
        XCTAssertNil(body["phone"])
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty)
    }

    func testAnEntryForAnotherAmountIsNeverSigned() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script()))
        let bigger = OutgoingPayment(
            from: EscrowRig.sender, route: .phone("+2348012345678"), amount: try USDCAmount(parsing: "250"), reason: "Dinner on Friday", dropID: EscrowRig.dropID)
        do {
            _ = try await service(rig).send(bigger, idempotencyKey: "key-3")
            XCTFail("signed an entry for a different amount")
        } catch {
            XCTAssertEqual(error.reason, .signingFailed)
        }
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty)
    }

    func testAnEarlierAttemptThatLandedIsASuccessNotASecondPayment() async throws {
        // The first answer was lost; the retry finds the drop already exists. The contract holds the money: report success.
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 409, code: "conflict", message: "a drop with this dropId already exists")],
            dropURL: [try Self.dropReply(amount: "25000000")],
        ])))
        let receipt = try await service(rig).send(payment(route: .phone("+2348012345678")), idempotencyKey: "key-4")
        XCTAssertTrue(receipt.confirmed)
        XCTAssertNotNil(receipt.expiresAt)
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty, "nothing is signed or submitted a second time")
    }

    func testAConflictForADifferentPaymentIsAFailure() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 409, code: "conflict", message: "a drop with this dropId already exists")],
            dropURL: [try Self.dropReply(amount: "99999999")],
        ])))
        do {
            _ = try await service(rig).send(payment(route: .phone("+2348012345678")), idempotencyKey: "key-5")
            XCTFail("another payment's drop was reported as this one")
        } catch {
            XCTAssertEqual(error.reason, .closedByRelay)
        }
    }

    func testAPhonePaymentOnARelayWithoutAnAttesterIsRefusedInWords() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 503, code: "unavailable", message: "phone payments are off")],
        ])))
        do {
            _ = try await service(rig).send(payment(route: .phone("+2348012345678")), idempotencyKey: "key-6")
            XCTFail()
        } catch {
            XCTAssertEqual(error.message, "This kind of payment isn't available right now. Try again later.")
            XCTAssertFalse(error.needsNewIdempotencyKey)
        }
    }

    func testAnOverdraftIsReportedAsNotEnoughMoneyAndLocksNothing() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport(try script(extra: [
            prepare: [RelaySample.error(status: 422, code: "simulation_failed", message: "simulation failed")],
        ])))
        do {
            _ = try await service(rig).send(payment(route: .phone("+2348012345678")), idempotencyKey: "key-7")
            XCTFail()
        } catch {
            XCTAssertEqual(error.reason, .insufficientFunds)
        }
        let submitted = await rig.transport.bodies(for: submit)
        XCTAssertTrue(submitted.isEmpty)
    }

    func testAPastedAddressIsAPlainTransferThatNeverTouchesTheEscrow() async throws {
        let rig = try EscrowRig(transport: ScriptedTransport([
            deploy: [try RelaySample("deploy", directory: "relay-v1").replying()],
            "POST /v1/transfers/prepare": [try RelaySample("prepare", directory: "relay-v1").replying()],
        ]))
        do {
            _ = try await service(rig).send(payment(route: .address(EscrowRig.recipient)), idempotencyKey: "key-8")
        } catch {
            // The v1 sample entry is for a different transfer: the guard refuses it. What matters is where the call went.
        }
        let paths = await rig.transport.paths()
        XCTAssertTrue(paths.contains("POST /v1/transfers/prepare"))
        XCTAssertFalse(paths.contains { $0.contains("/v1/drops") }, "a pasted address is not an escrow payment (D-041)")
    }

    static func dropReply(amount: String) throws -> ScriptedTransport.Reply {
        let list = try RelaySample("drops-list").responseObject["drops"] as! [[String: Any]]
        var drop = list[0]
        drop["dropId"] = EscrowRig.dropID.hex
        drop["amount"] = amount
        return .init(body: try JSONSerialization.data(withJSONObject: drop))
    }
}
