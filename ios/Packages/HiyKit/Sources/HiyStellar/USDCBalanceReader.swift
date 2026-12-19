import Foundation
import HiyCore
import stellarsdk

public enum BalanceError: Error, Equatable, Sendable {
    /// The request never completed (offline, timeout, TLS).
    case transport(String)
    /// The RPC answered with an error or with something this client cannot read.
    case invalidResponse(String)
    /// The balance does not fit Int64 base units (SPEC 8).
    case overflow
}

/// Reads an account's USDC balance straight from Soroban RPC (`getLedgerEntries`), without the relay: the
/// relay has no balance endpoint and D-034 adds no backend. Only for a `C...` holder, whose balance lives in
/// the Stellar Asset Contract's own storage as `Balance(address) -> { amount, authorized, clawback }`.
///
/// A holder that has never received USDC has no entry. That is a balance of zero, not an error.
public struct USDCBalanceReader: Sendable {
    public static let testnetRPC = URL(string: "https://soroban-testnet.stellar.org")!

    public let rpcURL: URL
    public let usdcContract: StellarAddress
    private let transport: any HTTPTransport

    public init(rpcURL: URL = Self.testnetRPC, network: NetworkConfig, transport: any HTTPTransport = URLSessionTransport()) {
        self.rpcURL = rpcURL
        self.usdcContract = network.usdcContract
        self.transport = transport
    }

    public func balance(of holder: StellarAddress) async throws -> USDCAmount {
        let key = try Self.ledgerKeyBase64(contract: usdcContract, holder: holder)
        let entries = try await ledgerEntries(keys: [key])
        guard let entry = entries.first else { return .zero }
        return try Self.amount(fromEntryXDR: entry)
    }

    // MARK: Pure parts (unit-tested without a network)

    /// base64 XDR of `LedgerKey::ContractData(usdc, Vec[Symbol("Balance"), Address(holder)], Persistent)`.
    public static func ledgerKeyBase64(contract: StellarAddress, holder: StellarAddress) throws -> String {
        guard holder.kind == .contract else { throw BalanceError.invalidResponse("holder is not a contract address") }
        let key = SCValXDR.vec([
            .symbol("Balance"),
            .address(try SCAddressXDR(contractId: holder.string)),
        ])
        let data = LedgerKeyContractDataXDR(
            contract: try SCAddressXDR(contractId: contract.string), key: key, durability: ContractDataDurability.persistent)
        guard let text = LedgerKeyXDR.contractData(data).xdrEncoded else {
            throw BalanceError.invalidResponse("the ledger key could not be encoded")
        }
        return text
    }

    /// The `amount` field of a SAC balance entry (a ledger entry's data, base64 XDR).
    public static func amount(fromEntryXDR xdr: String) throws -> USDCAmount {
        let data: LedgerEntryDataXDR
        do { data = try LedgerEntryDataXDR(fromBase64: xdr) } catch {
            throw BalanceError.invalidResponse("the ledger entry is not readable XDR")
        }
        guard let fields = data.contractData?.val.map else { throw BalanceError.invalidResponse("the balance entry is not a map") }
        guard let amount = fields.first(where: { $0.key.symbol == "amount" })?.val.i128 else {
            throw BalanceError.invalidResponse("the balance entry has no i128 amount")
        }
        // A balance is never negative and, for Hiy, never above Int64: hi must be 0 and lo must fit.
        guard amount.hi == 0, amount.lo <= UInt64(Int64.max) else {
            throw amount.hi < 0 ? BalanceError.invalidResponse("negative balance") : BalanceError.overflow
        }
        return try USDCAmount(baseUnits: Int64(amount.lo))
    }

    // MARK: JSON-RPC

    private struct RPCRequest: Encodable {
        let jsonrpc = "2.0"
        let id = 1
        let method = "getLedgerEntries"
        let params: Params
        struct Params: Encodable { let keys: [String] }
    }

    private struct RPCResponse: Decodable {
        let result: Result?
        let error: RPCError?
        struct Result: Decodable { let entries: [Entry]? }
        struct Entry: Decodable { let xdr: String }
        struct RPCError: Decodable { let code: Int?; let message: String? }
    }

    private func ledgerEntries(keys: [String]) async throws -> [String] {
        var request = URLRequest(url: rpcURL)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.timeoutInterval = 15
        request.httpBody = try JSONEncoder().encode(RPCRequest(params: .init(keys: keys)))
        let data: Data
        let http: HTTPURLResponse
        do { (data, http) = try await transport.send(request) } catch let error as RelayError {
            throw BalanceError.transport(String(describing: error))
        } catch { throw BalanceError.transport(error.localizedDescription) }
        guard (200..<300).contains(http.statusCode) else { throw BalanceError.invalidResponse("HTTP \(http.statusCode)") }
        let response: RPCResponse
        do { response = try JSONDecoder().decode(RPCResponse.self, from: data) } catch {
            throw BalanceError.invalidResponse("the RPC answer is not JSON-RPC")
        }
        if let rpcError = response.error { throw BalanceError.invalidResponse("RPC error: \(rpcError.message ?? "unknown")") }
        return (response.result?.entries ?? []).map(\.xdr)
    }
}
