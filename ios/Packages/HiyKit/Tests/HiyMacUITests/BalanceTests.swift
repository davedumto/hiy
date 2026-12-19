import HiyCore
import HiyStellar
import XCTest
@testable import HiyMacUI

/// A balance reader the test steers: the next value, the next failure, or a read that waits to be released.
actor ScriptedBalance: BalanceReading {
    enum Step: Sendable { case value(String), fail, hold }
    private var steps: [Step]
    private var held: CheckedContinuation<Void, Never>?
    private var released = false
    init(_ steps: [Step]) { self.steps = steps }

    func balance(of holder: StellarAddress) async throws -> USDCAmount {
        let step = steps.isEmpty ? .fail : steps.removeFirst()
        switch step {
        case .value(let text): return try USDCAmount(parsing: text)
        case .fail: throw SendFailure(reason: .offline, message: "offline")
        case .hold:
            if !released { await withCheckedContinuation { held = $0 } }
            return try USDCAmount(parsing: "1")
        }
    }

    func release() { released = true; held?.resume(); held = nil }
    func push(_ more: [Step]) { steps += more }
}

@MainActor
final class BalanceTests: XCTestCase {
    private func amount(_ text: String) throws -> USDCAmount { try USDCAmount(parsing: text) }

    // MARK: Rounding (always down, two decimals, Int64 base units)

    func testRoundsDownToTwoDecimals() throws {
        XCTAssertEqual(try amount("1.2345678").dollarsDisplay, "$1.23")
        XCTAssertEqual(try amount("0.9999999").dollarsDisplay, "$0.99")
        XCTAssertEqual(try amount("0.0099999").dollarsDisplay, "$0.00")
        XCTAssertEqual(try amount("0.01").dollarsDisplay, "$0.01")
        XCTAssertEqual(try amount("1234567.899").dollarsDisplay, "$1,234,567.89")
        XCTAssertEqual(try amount("0").dollarsDisplay, "$0.00")
        XCTAssertEqual(try USDCAmount(baseUnits: 12_345_678).dollarsDisplay, "$1.23")
    }

    func testTheHiddenBalanceShowsFourDotsAndNeverTheAmount() throws {
        let value = try amount("12.5")
        XCTAssertEqual(BalanceFormat.amount(value, hidden: true), "••••")
        XCTAssertEqual(BalanceFormat.amount(value, hidden: false), "$12.50")
    }

    // MARK: The states the header shows

    func testFirstLoadIsASkeletonNotZero() throws {
        XCTAssertEqual(BalanceView.make(state: .unknown, last: nil, confirmedAt: nil), .skeleton)
        XCTAssertEqual(BalanceView.make(state: .loading, last: nil, confirmedAt: nil), .skeleton)
        XCTAssertNil(BalanceView.skeleton.amount, "a skeleton has no amount, so it can never read $0.00")
    }

    func testLoadingKeepsTheLastKnownValueAndSaysUpdating() throws {
        let last = try amount("5")
        XCTAssertEqual(BalanceView.make(state: .loading, last: last, confirmedAt: Date()), .value(last, updating: true))
    }

    func testAFailedReadShowsTheLastConfirmedValueWithItsTime() throws {
        let last = try amount("5")
        let when = Date(timeIntervalSince1970: 1_766_000_000)
        XCTAssertEqual(BalanceView.make(state: .failed, last: last, confirmedAt: when), .stale(last, asOf: when))
    }

    func testAFailedFirstReadHasNoAmountAtAll() {
        XCTAssertEqual(BalanceView.make(state: .failed, last: nil, confirmedAt: nil), .unavailable)
    }

    func testTheAsOfLineUsesTheTimeInThePersonsZone() {
        let date = Date(timeIntervalSince1970: 1_766_000_000)
        let utc = BalanceFormat.asOf(date, locale: Locale(identifier: "en_GB"), timeZone: TimeZone(identifier: "UTC")!)
        XCTAssertEqual(utc, "As of 19:33")
    }

    // MARK: Through the model

    func testALoadingModelShowsASkeletonThenTheValue() async throws {
        let reader = ScriptedBalance([.hold])
        let model = try await ModelFixture.model(balance: reader, readInitialBalance: false)
        XCTAssertEqual(model.balanceView, .skeleton, "before any read")
        model.refreshBalance()
        XCTAssertEqual(model.balanceView, .skeleton, "while the first read runs")
        await reader.release()
        await model.waitForBalance()
        XCTAssertEqual(model.balanceView, .value(try amount("1"), updating: false))
    }

    func testOfflineKeepsTheLastConfirmedBalanceAndTheTimeItWasConfirmed() async throws {
        let reader = ScriptedBalance([.value("12.34"), .fail])
        let confirmed = Date(timeIntervalSince1970: 1_766_000_000)
        let model = try await ModelFixture.model(balance: reader, now: { confirmed })
        XCTAssertEqual(model.balanceView, .value(try amount("12.34"), updating: false))
        model.refreshBalance()
        await model.waitForBalance()
        XCTAssertEqual(model.balanceView, .stale(try amount("12.34"), asOf: confirmed))
    }

    func testOfflineFromTheStartIsUnavailableNotZero() async throws {
        let model = try await ModelFixture.model(balance: ScriptedBalance([.fail]))
        XCTAssertEqual(model.balanceView, .unavailable)
        XCTAssertNil(model.balanceView.amount)
    }

    func testALiveIncrementIsNoticed() async throws {
        let model = try await ModelFixture.model(balance: ScriptedBalance([.value("10"), .value("12.5")]))
        XCTAssertNil(model.balanceMovement, "the first read is not a movement")
        model.refreshBalance()
        await model.waitForBalance()
        XCTAssertEqual(model.balanceMovement, .up(by: try amount("2.5")))
        XCTAssertEqual(model.balanceView, .value(try amount("12.5"), updating: false))
    }

    func testALiveDecrementIsNoticed() async throws {
        let model = try await ModelFixture.model(balance: ScriptedBalance([.value("10"), .value("7.25")]))
        model.refreshBalance()
        await model.waitForBalance()
        XCTAssertEqual(model.balanceMovement, .down(by: try amount("2.75")))
    }

    func testAnUnchangedReadIsNoMovement() async throws {
        let model = try await ModelFixture.model(balance: ScriptedBalance([.value("10"), .value("10")]))
        model.refreshBalance()
        await model.waitForBalance()
        XCTAssertNil(model.balanceMovement)
    }

    func testMovementIsComputedInBaseUnitsWithoutFloatingPoint() throws {
        let old = try USDCAmount(baseUnits: 9_007_199_254_740_993) // 2^53 + 1: a Double would lose the last unit
        let new = try USDCAmount(baseUnits: 9_007_199_254_740_994)
        XCTAssertEqual(BalanceMovement.between(old, new), .up(by: try USDCAmount(baseUnits: 1)))
    }

    // MARK: Hidden, and remembered

    func testHidingTheBalanceIsRememberedAcrossLaunches() async throws {
        let prefs = MemoryPreferences()
        let first = try await ModelFixture.model(preferences: prefs)
        XCTAssertFalse(first.balanceHidden)
        first.toggleBalanceHidden()
        XCTAssertTrue(first.balanceHidden)
        let relaunched = try await ModelFixture.model(preferences: prefs)
        XCTAssertTrue(relaunched.balanceHidden, "a new launch reads the same preference")
        relaunched.toggleBalanceHidden()
        let again = try await ModelFixture.model(preferences: prefs)
        XCTAssertFalse(again.balanceHidden)
    }

    func testHidingDoesNotChangeWhatTheModelKnows() async throws {
        let model = try await ModelFixture.model(balance: ScriptedBalance([.value("42")]))
        model.toggleBalanceHidden()
        XCTAssertEqual(model.displayedBalance, try amount("42"), "sending still checks the real balance")
        XCTAssertEqual(model.balanceView.amount, try amount("42"))
    }

    // MARK: Where it shows

    func testTheCardShowsAboveAConversationAndUnderEveryBackBarButTheBalanceScreen() async throws {
        let model = try await ModelFixture.model()
        XCTAssertFalse(model.popoverShowsBalanceCard, "a new wallet's home shows the balance large")
        XCTAssertFalse(model.routeShowsBalanceCard, "nothing is pushed")
        model.push(.settings)
        XCTAssertTrue(model.routeShowsBalanceCard)
        XCTAssertFalse(model.popoverShowsBalanceCard, "a pushed screen carries the card under its own back bar")
        model.push(.wallet)
        XCTAssertFalse(model.routeShowsBalanceCard, "the balance screen is the balance: no second copy")
        model.pop(); model.pop()
        model.sampleDataOn = true
        XCTAssertTrue(model.popoverShowsBalanceCard, "a conversation shows the card above it")
        XCTAssertFalse(model.routeShowsBalanceCard)
    }

    // MARK: Sample data (D-082)

    func testSampleDataIsOffAtLaunchSoANewWalletShowsNothingMadeUp() async throws {
        let model = try await ModelFixture.model()
        XCTAssertFalse(model.sampleDataOn)
        XCTAssertTrue(model.conversations.isEmpty)
        XCTAssertFalse(model.showsConversations)
    }
}
