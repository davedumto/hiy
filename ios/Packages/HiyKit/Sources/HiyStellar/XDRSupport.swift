import Foundation
import HiyCore
import stellarsdk

public enum XDRSupportError: Error, Equatable, Sendable {
    /// An address that is neither a `G...` account nor a `C...` contract (muxed, claimable balance, pool).
    case unsupportedAddress
    case payloadLength(Int)
    case duplicateMapKey(String)
}

extension StellarAddress {
    /// The XDR `SCAddress` for this address. Built from the strkey text with the Soneso SDK's own
    /// parser, so the two strkey implementations check each other.
    public func scAddress() throws -> SCAddressXDR {
        switch kind {
        case .account: return try SCAddressXDR(accountId: string)
        case .contract: return try SCAddressXDR(contractId: string)
        }
    }

    public init(scAddress: SCAddressXDR) throws {
        switch scAddress {
        case .account(let key): try self.init(kind: .account, payload: Data(key.bytes))
        case .contract(let id): try self.init(kind: .contract, payload: id.wrapped)
        default: throw XDRSupportError.unsupportedAddress
        }
    }
}

/// The XDR bytes of any encodable value.
func xdrBytes(_ value: any XDREncodable) throws -> Data {
    Data(try XDREncoder.encode(value))
}

extension SCValXDR {
    /// A Soroban `contracttype` struct: an ScVal map whose keys are symbols, sorted by their UTF-8
    /// bytes. The host rejects a map whose keys are out of order.
    static func symbolMap(_ entries: [(key: String, value: SCValXDR)]) throws -> SCValXDR {
        let sorted = entries.sorted { Array($0.key.utf8).lexicographicallyPrecedes(Array($1.key.utf8)) }
        for index in sorted.indices.dropFirst() where sorted[index].key == sorted[index - 1].key {
            throw XDRSupportError.duplicateMapKey(sorted[index].key)
        }
        return .map(sorted.map { SCMapEntryXDR(key: .symbol($0.key), val: $0.value) })
    }

    static func u32Vec(_ values: [UInt32]) -> SCValXDR {
        .vec(values.map { .u32($0) })
    }
}

/// Which credentials arm an authorization entry carries. Hiy only signs `addressV2` (D-018).
public enum CredentialsKind: String, Sendable, Equatable {
    case sourceAccount
    case addressV1
    case addressV2
    case addressWithDelegates

    public init(_ credentials: SorobanCredentialsXDR) {
        switch credentials {
        case .sourceAccount: self = .sourceAccount
        case .address: self = .addressV1
        case .addressV2: self = .addressV2
        case .addressWithDelegates: self = .addressWithDelegates
        }
    }
}
