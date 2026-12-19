import HiyCore
import XCTest
@testable import HiyStellar

final class TransferIntentTests: XCTestCase {
    private let account = "GBSRQIQ7UVUVWR7PGU5MRROQJBI3HPGJZZE5QFDNRASRWTLCCMJFZZHH"
    private let contract = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR"

    func testBuildsForAContractSenderAndEitherRecipientKind() throws {
        let amount = try USDCAmount(baseUnits: 1)
        XCTAssertNoThrow(try TransferIntent(from: StellarAddress(contract), to: StellarAddress(account), amount: amount))
        XCTAssertNoThrow(try TransferIntent(from: StellarAddress(contract), to: StellarAddress(contract), amount: amount))
    }

    func testRejectsAnAccountSender() throws {
        XCTAssertThrowsError(try TransferIntent(from: StellarAddress(account), to: StellarAddress(contract), amount: USDCAmount(baseUnits: 1))) {
            XCTAssertEqual($0 as? TransferIntentError, .fromNotContract)
        }
    }

    func testRejectsZeroAmount() throws {
        XCTAssertThrowsError(try TransferIntent(from: StellarAddress(contract), to: StellarAddress(account), amount: .zero)) {
            XCTAssertEqual($0 as? TransferIntentError, .amountNotPositive)
        }
    }
}
