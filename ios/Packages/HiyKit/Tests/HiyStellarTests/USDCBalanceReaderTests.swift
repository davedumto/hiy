import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

private actor CannedTransport: HTTPTransport {
    private let status: Int
    private let body: String
    private(set) var lastBody: Data?
    private let failure: (any Error)?

    init(status: Int = 200, body: String = "", failure: (any Error)? = nil) {
        self.status = status
        self.body = body
        self.failure = failure
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lastBody = request.httpBody
        if let failure { throw failure }
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!)
    }
}

final class USDCBalanceReaderTests: XCTestCase {
    private let holder = try! StellarAddress("CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY", expecting: .contract)

    private func network() throws -> NetworkConfig { try NetworkConfig.bundledTestnet() }

    /// A SAC balance entry as the chain stores it: `{ amount: i128, authorized: bool, clawback: bool }`.
    private func entryXDR(hi: Int64 = 0, lo: UInt64) throws -> String {
        let usdc = try SCAddressXDR(contractId: network().usdcContract.string)
        let value = SCValXDR.map([
            SCMapEntryXDR(key: .symbol("amount"), val: .i128(Int128PartsXDR(hi: hi, lo: lo))),
            SCMapEntryXDR(key: .symbol("authorized"), val: .bool(true)),
            SCMapEntryXDR(key: .symbol("clawback"), val: .bool(false)),
        ])
        let entry = ContractDataEntryXDR(
            ext: .void, contract: usdc, key: .vec([.symbol("Balance"), .address(try SCAddressXDR(contractId: holder.string))]),
            durability: .persistent, val: value)
        return try xdrBytes(LedgerEntryDataXDR.contractData(entry)).base64EncodedString()
    }

    private func reply(entries: [String]) -> String {
        let list = entries.map { "{\"key\":\"k\",\"xdr\":\"\($0)\",\"lastModifiedLedgerSeq\":1}" }.joined(separator: ",")
        return "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"entries\":[\(list)],\"latestLedger\":2}}"
    }

    func testReadsTheAmountField() async throws {
        let transport = CannedTransport(body: reply(entries: [try entryXDR(lo: 123_456_789)]))
        let reader = USDCBalanceReader(network: try network(), transport: transport)
        let balance = try await reader.balance(of: holder)
        XCTAssertEqual(balance.baseUnits, 123_456_789)
    }

    func testNoEntryMeansZero() async throws {
        let transport = CannedTransport(body: reply(entries: []))
        let reader = USDCBalanceReader(network: try network(), transport: transport)
        let balance = try await reader.balance(of: holder)
        XCTAssertEqual(balance, .zero)
    }

    func testMissingEntriesFieldMeansZero() async throws {
        let transport = CannedTransport(body: "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"latestLedger\":2}}")
        let balance = try await USDCBalanceReader(network: try network(), transport: transport).balance(of: holder)
        XCTAssertEqual(balance, .zero)
    }

    func testRequestAsksForTheDerivedKeyOnly() async throws {
        let transport = CannedTransport(body: reply(entries: []))
        _ = try await USDCBalanceReader(network: try network(), transport: transport).balance(of: holder)
        let sent = await transport.lastBody
        let body = try XCTUnwrap(sent)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(json["method"] as? String, "getLedgerEntries")
        let keys = try XCTUnwrap((json["params"] as? [String: Any])?["keys"] as? [String])
        XCTAssertEqual(keys, [try USDCBalanceReader.ledgerKeyBase64(contract: network().usdcContract, holder: holder)])
    }

    func testLedgerKeyIsTheSACBalanceKey() throws {
        let text = try USDCBalanceReader.ledgerKeyBase64(contract: network().usdcContract, holder: holder)
        guard case .contractData(let key) = try LedgerKeyXDR(fromBase64: text) else { return XCTFail("not contract data") }
        XCTAssertEqual(key.durability, .persistent)
        XCTAssertEqual(key.key.vec?.first?.symbol, "Balance")
        XCTAssertEqual(key.key.vec?.count, 2)
    }

    func testAGAccountHolderIsRefused() throws {
        let g = try StellarAddress(NetworkConfig.circleTestnetUSDCIssuer, expecting: .account)
        XCTAssertThrowsError(try USDCBalanceReader.ledgerKeyBase64(contract: network().usdcContract, holder: g))
    }

    func testBalanceAboveInt64IsAnOverflowNotATruncation() throws {
        XCTAssertThrowsError(try USDCBalanceReader.amount(fromEntryXDR: entryXDR(lo: UInt64(Int64.max) + 1))) {
            XCTAssertEqual($0 as? BalanceError, .overflow)
        }
        XCTAssertThrowsError(try USDCBalanceReader.amount(fromEntryXDR: entryXDR(hi: 1, lo: 0))) {
            XCTAssertEqual($0 as? BalanceError, .overflow)
        }
    }

    func testNegativeBalanceIsRefused() throws {
        XCTAssertThrowsError(try USDCBalanceReader.amount(fromEntryXDR: entryXDR(hi: -1, lo: UInt64.max))) {
            guard case .invalidResponse? = $0 as? BalanceError else { return XCTFail("\($0)") }
        }
    }

    func testMaxInt64IsAccepted() throws {
        XCTAssertEqual(try USDCBalanceReader.amount(fromEntryXDR: entryXDR(lo: UInt64(Int64.max))).baseUnits, Int64.max)
    }

    func testGarbageEntryIsInvalidResponse() {
        XCTAssertThrowsError(try USDCBalanceReader.amount(fromEntryXDR: "not xdr")) {
            guard case .invalidResponse? = $0 as? BalanceError else { return XCTFail("\($0)") }
        }
    }

    func testEntryWithoutAmountIsInvalidResponse() throws {
        let usdc = try SCAddressXDR(contractId: network().usdcContract.string)
        let entry = ContractDataEntryXDR(
            ext: .void, contract: usdc, key: .vec([.symbol("Balance")]), durability: .persistent,
            val: .map([SCMapEntryXDR(key: .symbol("authorized"), val: .bool(true))]))
        let text = try xdrBytes(LedgerEntryDataXDR.contractData(entry)).base64EncodedString()
        XCTAssertThrowsError(try USDCBalanceReader.amount(fromEntryXDR: text))
    }

    func testHTTPErrorAndRPCErrorAndTransportFailure() async throws {
        let net = try network()
        do {
            _ = try await USDCBalanceReader(network: net, transport: CannedTransport(status: 503)).balance(of: holder)
            XCTFail("expected a throw")
        } catch { XCTAssertEqual(error as? BalanceError, .invalidResponse("HTTP 503")) }
        do {
            let body = "{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32602,\"message\":\"bad key\"}}"
            _ = try await USDCBalanceReader(network: net, transport: CannedTransport(body: body)).balance(of: holder)
            XCTFail("expected a throw")
        } catch { XCTAssertEqual(error as? BalanceError, .invalidResponse("RPC error: bad key")) }
        do {
            _ = try await USDCBalanceReader(network: net, transport: CannedTransport(failure: URLError(.notConnectedToInternet))).balance(of: holder)
            XCTFail("expected a throw")
        } catch { guard case .transport? = error as? BalanceError else { return XCTFail("\(error)") } }
        do {
            _ = try await USDCBalanceReader(network: net, transport: CannedTransport(body: "<html>")).balance(of: holder)
            XCTFail("expected a throw")
        } catch { guard case .invalidResponse? = error as? BalanceError else { return XCTFail("\(error)") } }
    }
}
