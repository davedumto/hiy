import HiyCore
import XCTest
@testable import HiyMacUI
@testable import HiyStellar

final class SendFailureTests: XCTestCase {
    /// The deck promises "Your money hasn't moved" (D-053), so it may only be shown when that is certain.
    func testTheMoneyIsOnlyPromisedBackWhenNothingCanHaveReachedTheNetwork() {
        let certain: [SendFailure.Reason] = [.insufficientFunds, .signingFailed, .closedByRelay, .failedOnChain]
        let unsure: [SendFailure.Reason] = [.offline, .other]
        for reason in certain { XCTAssertTrue(SendFailure(reason: reason, message: "").moneyDidNotMove, "\(reason)") }
        for reason in unsure { XCTAssertFalse(SendFailure(reason: reason, message: "").moneyDidNotMove, "\(reason)") }
    }

    /// What the relay says is for developers ("the transaction failed on chain"). The screen shows its own words.
    func testTheRelaysOwnFailureTextNeverReachesTheScreen() async throws {
        let relayText = "the transaction failed on chain: HostError Contract #3"
        let failure = try JSONDecoder().decode(
            TransferStatus.Failure.self, from: Data(#"{"code":"transaction_failed","message":"\#(relayText)","cause":null}"#.utf8))
        let failed = TransferStatus(preparedID: "p1", status: .failed, txHash: nil, failure: failure)
        do {
            _ = try await RelaySendService.settle(
                submitted: SubmittedTransfer(txHash: String(repeating: "a", count: 64), status: .pending), preparedID: "p1", attempts: 2,
                delay: .milliseconds(1), status: { _ in failed })
            XCTFail("a failed transaction settled")
        } catch let error as SendFailure {
            XCTAssertEqual(error.message, "The hiy didn't go through.")
            XCTAssertFalse(error.message.contains("transaction"))
            XCTAssertTrue(error.moneyDidNotMove)
        }
    }
}
