import Foundation
import HiyCore
import HiyStellar

/// What the cross-check needs from the relay: its prediction for a passkey. `RelayClient` is the real one.
public protocol AddressPredicting: Sendable {
    func predict(credentialID: Data, publicKey65: Data) async throws -> StellarAddress
}

extension RelayClient: AddressPredicting {
    public func predict(credentialID: Data, publicKey65: Data) async throws -> StellarAddress {
        try await predictAccount(credentialID: credentialID, publicKey65: publicKey65)
    }
}

/// The real `AddressDeriver` (D-033): the address is computed here, from the network's factory and verifier
/// and the relay's fixed salt. The relay is asked only to confirm it.
public struct LocalAddressDeriver: AddressDeriver {
    private let network: NetworkConfig
    private let relay: any AddressPredicting

    public init(network: NetworkConfig, relay: any AddressPredicting) {
        self.network = network
        self.relay = relay
    }

    public func derive(publicKey65: Data, credentialID: Data) throws -> StellarAddress {
        try SmartAccountAddress.derive(network: network, publicKey65: publicKey65, credentialID: credentialID)
    }

    /// Any failure to get an answer is `unavailable`, never a mismatch: only an address that disagrees is one.
    public func crossCheck(local: StellarAddress, publicKey65: Data, credentialID: Data) async -> CrossCheckResult {
        do {
            let predicted = try await relay.predict(credentialID: credentialID, publicKey65: publicKey65)
            return predicted == local ? .match : .mismatch(relay: predicted)
        } catch {
            return .unavailable(String(describing: error))
        }
    }
}
