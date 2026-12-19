import CryptoKit
import HiyCore
import HiyStellar
import XCTest
@testable import HiyMacUI

private actor FakeSend: SendService {
    enum Mode { case succeed, fail(SendFailure), hang }
    private var mode: Mode
    private(set) var calls: [(payment: OutgoingPayment, key: String)] = []
    private var gate: CheckedContinuation<Void, Never>?
    private var released = false

    init(_ mode: Mode) { self.mode = mode }

    func set(_ mode: Mode) { self.mode = mode }
    func release() { released = true; gate?.resume(); gate = nil }

    func send(_ payment: OutgoingPayment, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        calls.append((payment, idempotencyKey))
        switch mode {
        case .succeed: return SendReceipt(txHash: String(repeating: "a", count: 64), confirmed: true)
        case .fail(let failure): throw failure
        case .hang:
            if !released { await withCheckedContinuation { gate = $0 } }
            return SendReceipt(txHash: String(repeating: "b", count: 64), confirmed: true)
        }
    }
}

@MainActor
final class SendFlowTests: XCTestCase {
    private func address(_ seed: String) -> StellarAddress {
        try! StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data(seed.utf8))))
    }

    private func flow(
        _ service: FakeSend, balance: USDCAmount? = try? USDCAmount(parsing: "100"), to address: StellarAddress? = nil,
        progress: @escaping @MainActor (PaymentCard.Status) -> Void = { _ in }
    ) -> SendFlow {
        let person = Person(id: "t", name: "Tobi", tintKey: "Tobi", address: address ?? self.address("tobi"))
        return SendFlow(recipient: person, from: self.address("me"), service: service, knownBalance: balance, onProgress: progress)
    }

    private func type(_ flow: SendFlow, _ text: String) {
        for c in text { flow.entry.press(c == "." ? .point : .digit(Int(String(c))!)) }
    }

    func testHappyPathWalksAmountReasonReviewAndSends() async throws {
        let service = FakeSend(.succeed)
        var statuses = [PaymentCard.Status]()
        let f = flow(service) { statuses.append($0) }
        type(f, "12")
        f.amountNext(); XCTAssertEqual(f.step, .reason)
        f.reason = "Taxi from the airport"
        f.reasonNext(); XCTAssertEqual(f.step, .review)
        f.confirm(); XCTAssertEqual(f.step, .sending)
        await f.waitUntilSettled()
        guard case .sent(let receipt) = f.step else { return XCTFail("\(f.step)") }
        XCTAssertTrue(receipt.confirmed)
        XCTAssertEqual(statuses, [.sending, .sent])
        let calls = await service.calls
        XCTAssertEqual(calls.count, 1)
        XCTAssertEqual(calls[0].payment.amount.baseUnits, 120_000_000)
        XCTAssertEqual(calls[0].payment.route, .address(address("tobi")))
        XCTAssertEqual(calls[0].payment.from, address("me"))
    }

    func testNoAmountCannotAdvance() {
        let f = flow(FakeSend(.succeed))
        f.amountNext()
        XCTAssertEqual(f.step, .amount)
        XCTAssertEqual(f.problemBeforeReview, .noAmount)
    }

    func testReasonIsRequiredAndWhitespaceDoesNotCount() {
        let f = flow(FakeSend(.succeed))
        type(f, "5"); f.amountNext()
        f.reason = "   \n "
        XCTAssertEqual(f.problemBeforeReview, .reasonRequired)
        f.reasonNext(); XCTAssertEqual(f.step, .reason)
        f.reason = "  lunch  "
        XCTAssertNil(f.problemBeforeReview)
        XCTAssertEqual(f.trimmedReason, "lunch")
    }

    func testMoreThanTheBalanceIsRefusedBeforeReview() {
        let f = flow(FakeSend(.succeed), balance: try? USDCAmount(parsing: "10"))
        type(f, "12"); f.reason = "x"
        XCTAssertEqual(f.problemBeforeReview, .notEnoughMoney)
    }

    func testExactBalanceIsAllowed() {
        let f = flow(FakeSend(.succeed), balance: try? USDCAmount(parsing: "12"))
        type(f, "12"); f.reason = "x"
        XCTAssertNil(f.problemBeforeReview)
    }

    func testUnknownBalanceNeverBlocks() {
        let f = flow(FakeSend(.succeed), balance: nil)
        type(f, "999999"); f.reason = "x"
        XCTAssertNil(f.problemBeforeReview)
    }

    func testRecipientWithoutAnAddressCannotBePaid() {
        let person = Person(id: "n", name: "No address", tintKey: "Ama", address: nil)
        let f = SendFlow(recipient: person, from: address("me"), service: FakeSend(.succeed), knownBalance: nil)
        type(f, "1"); f.reason = "x"
        XCTAssertEqual(f.problemBeforeReview, .noAddress)
    }

    func testPayingYourselfIsRefused() {
        let f = flow(FakeSend(.succeed), to: address("me"))
        type(f, "1"); f.reason = "x"
        XCTAssertEqual(f.problemBeforeReview, .sendingToYourself)
    }

    func testConfirmOutsideReviewDoesNothing() async {
        let service = FakeSend(.succeed)
        let f = flow(service)
        type(f, "1"); f.reason = "x"
        f.confirm()
        XCTAssertEqual(f.step, .amount)
        let calls = await service.calls
        XCTAssertTrue(calls.isEmpty)
    }

    func testDoubleTapOnSendSendsOnce() async {
        let service = FakeSend(.hang)
        let f = flow(service)
        type(f, "1"); f.amountNext(); f.reason = "x"; f.reasonNext()
        f.confirm(); f.confirm(); f.confirm()
        await Task.yield()
        await service.release()
        await f.waitUntilSettled()
        let calls = await service.calls
        XCTAssertEqual(calls.count, 1)
    }

    func testFailureShowsOnTheCardAndRetryReusesTheKey() async {
        let failure = SendFailure(reason: .offline, message: "You're offline. Hiy will send when you're back.")
        let service = FakeSend(.fail(failure))
        var statuses = [PaymentCard.Status]()
        let f = flow(service) { statuses.append($0) }
        type(f, "12"); f.amountNext(); f.reason = "x"; f.reasonNext()
        f.confirm(); await f.waitUntilSettled()
        XCTAssertEqual(f.step, .failed(failure))
        XCTAssertEqual(statuses.last, .failed(failure.message))
        let firstKey = f.idempotencyKey

        await service.set(.succeed)
        f.retry(); await f.waitUntilSettled()
        guard case .sent = f.step else { return XCTFail("\(f.step)") }
        XCTAssertEqual(f.idempotencyKey, firstKey, "an unknown outcome is retried with the same key so it cannot pay twice")
        let calls = await service.calls
        XCTAssertEqual(calls.map(\.key), [firstKey, firstKey])
    }

    func testAClosedTransferGetsANewKey() async {
        let closed = SendFailure(reason: .closedByRelay, message: "closed")
        let service = FakeSend(.fail(closed))
        let f = flow(service)
        type(f, "1"); f.amountNext(); f.reason = "x"; f.reasonNext()
        f.confirm(); await f.waitUntilSettled()
        let firstKey = f.idempotencyKey
        await service.set(.succeed)
        f.retry(); await f.waitUntilSettled()
        XCTAssertNotEqual(f.idempotencyKey, firstKey)
        let calls = await service.calls
        XCTAssertEqual(calls.count, 2)
        XCTAssertNotEqual(calls[0].key, calls[1].key)
    }

    func testRetryOnlyAfterAFailure() async {
        let service = FakeSend(.succeed)
        let f = flow(service)
        f.retry()
        XCTAssertEqual(f.step, .amount)
    }

    func testBackWalksTheStepsAndNeverLeavesASendingPayment() {
        let f = flow(FakeSend(.hang))
        type(f, "1"); f.amountNext(); f.reason = "x"; f.reasonNext()
        f.back(); XCTAssertEqual(f.step, .reason)
        f.back(); XCTAssertEqual(f.step, .amount)
        f.back(); XCTAssertEqual(f.step, .amount)
    }

    func testCardCarriesTheTrimmedReasonAndIsNotSample() {
        let f = flow(FakeSend(.succeed))
        type(f, "12"); f.reason = " Taxi "
        let card = f.card(status: .sending)
        XCTAssertEqual(card?.reason, "Taxi")
        XCTAssertEqual(card?.isSample, false)
        XCTAssertEqual(card?.amount.baseUnits, 120_000_000)
        XCTAssertNil(flow(FakeSend(.succeed)).card(status: .sending))
    }
}
