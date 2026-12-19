import Foundation

public enum NetworkConfigError: Error, Equatable, Sendable {
    case bundledDeploymentsMissing
    case malformedDeployments(String)
    case unsupportedNetwork(String)
    case invalidAddress(field: String, error: StellarAddressError)
    case invalidWasmHash(field: String)
    case factoryWasmHashMismatch
    /// The mainnet USDC issuer was configured for the test network. Hiy never touches mainnet USDC.
    case mainnetUSDCIssuerOnTestnet
}

/// Everything the client needs to know about one Stellar network: the passphrase, the canonical
/// USDC and the contracts Hiy deployed. Money only ever moves in `usdcContract`.
public struct NetworkConfig: Sendable, Equatable {
    public static let testnetPassphrase = "Test SDF Network ; September 2015"
    /// Circle's testnet USDC issuer. Never the mainnet one.
    public static let circleTestnetUSDCIssuer = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
    /// The Stellar Asset Contract of `USDC:circleTestnetUSDCIssuer` on testnet. It is a pure function
    /// of the asset and the passphrase, and a HiyStellar test re-derives it.
    public static let circleTestnetUSDCContract = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
    public static let mainnetUSDCIssuer = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"

    public let name: String
    public let passphrase: String
    public let usdcIssuer: StellarAddress
    /// The canonical USDC SAC (`C...`).
    public let usdcContract: StellarAddress
    public let webauthnVerifier: StellarAddress
    public let accountFactory: StellarAddress
    /// SHA-256 of the smart-account wasm the factory deploys from (32 bytes).
    public let accountWasmHash: Data
    /// The escrow contract (`C...`), or `nil` until one is deployed and added to `testnet.json`
    /// (`contracts.escrow.id`). Everything that needs it fails closed while it is `nil`.
    public let escrowContract: StellarAddress?

    public init(
        name: String,
        passphrase: String,
        usdcIssuer: StellarAddress,
        usdcContract: StellarAddress,
        webauthnVerifier: StellarAddress,
        accountFactory: StellarAddress,
        accountWasmHash: Data,
        escrowContract: StellarAddress? = nil
    ) throws {
        if passphrase == Self.testnetPassphrase, usdcIssuer.string == Self.mainnetUSDCIssuer {
            throw NetworkConfigError.mainnetUSDCIssuerOnTestnet
        }
        guard usdcIssuer.kind == .account else {
            throw NetworkConfigError.invalidAddress(
                field: "usdcIssuer", error: .wrongKind(expected: .account, actual: usdcIssuer.kind))
        }
        for (field, address) in [("usdcContract", usdcContract), ("webauthnVerifier", webauthnVerifier), ("accountFactory", accountFactory)]
        where address.kind != .contract {
            throw NetworkConfigError.invalidAddress(field: field, error: .wrongKind(expected: .contract, actual: address.kind))
        }
        if let escrowContract, escrowContract.kind != .contract {
            throw NetworkConfigError.invalidAddress(
                field: "escrowContract", error: .wrongKind(expected: .contract, actual: escrowContract.kind))
        }
        guard accountWasmHash.count == 32 else { throw NetworkConfigError.invalidWasmHash(field: "accountWasmHash") }
        self.name = name
        self.passphrase = passphrase
        self.usdcIssuer = usdcIssuer
        self.usdcContract = usdcContract
        self.webauthnVerifier = webauthnVerifier
        self.accountFactory = accountFactory
        self.accountWasmHash = accountWasmHash
        self.escrowContract = escrowContract
    }

    /// The testnet configuration from the copy of `contracts/deployments/testnet.json` bundled with
    /// HiyCore. A HiyCore test fails if that copy drifts from the file in `contracts/`.
    public static func bundledTestnet() throws -> NetworkConfig {
        guard let url = Bundle.module.url(forResource: "testnet", withExtension: "json"),
              let data = try? Data(contentsOf: url)
        else { throw NetworkConfigError.bundledDeploymentsMissing }
        return try testnet(deploymentsJSON: data)
    }

    /// Builds the testnet configuration from the bytes of a `testnet.json` deployments file.
    public static func testnet(deploymentsJSON: Data) throws -> NetworkConfig {
        let file: DeploymentsFile
        do {
            file = try JSONDecoder().decode(DeploymentsFile.self, from: deploymentsJSON)
        } catch {
            throw NetworkConfigError.malformedDeployments(String(describing: error))
        }
        guard file.network == "testnet", file.networkPassphrase == testnetPassphrase else {
            throw NetworkConfigError.unsupportedNetwork(file.network)
        }
        let contracts = file.contracts
        guard contracts.accountFactory.constructorArgs.accountWasmHash == contracts.smartAccount.wasmHash else {
            throw NetworkConfigError.factoryWasmHashMismatch
        }
        return try NetworkConfig(
            name: file.network,
            passphrase: file.networkPassphrase,
            usdcIssuer: try address(circleTestnetUSDCIssuer, field: "usdcIssuer"),
            usdcContract: try address(circleTestnetUSDCContract, field: "usdcContract"),
            webauthnVerifier: try address(contracts.webauthnVerifier.id, field: "webauthnVerifier.id"),
            accountFactory: try address(contracts.accountFactory.id, field: "accountFactory.id"),
            accountWasmHash: try wasmHash(contracts.smartAccount.wasmHash, field: "smartAccount.wasmHash"),
            escrowContract: try contracts.escrow.map { try address($0.id, field: "escrow.id") }
        )
    }

    private static func address(_ text: String, field: String) throws -> StellarAddress {
        do {
            return try StellarAddress(text)
        } catch let error as StellarAddressError {
            throw NetworkConfigError.invalidAddress(field: field, error: error)
        }
    }

    private static func wasmHash(_ hex: String, field: String) throws -> Data {
        guard hex == hex.lowercased(), let data = try? Data(hexString: hex), data.count == 32 else {
            throw NetworkConfigError.invalidWasmHash(field: field)
        }
        return data
    }
}

/// The subset of `testnet.json` the client reads. Unknown keys (tx hashes, wasm sizes) are ignored.
private struct DeploymentsFile: Decodable {
    struct Contract: Decodable {
        let id: String
    }

    struct Wasm: Decodable {
        let wasmHash: String
    }

    struct Factory: Decodable {
        struct ConstructorArgs: Decodable {
            let accountWasmHash: String

            private enum CodingKeys: String, CodingKey { case accountWasmHash = "account_wasm_hash" }
        }

        let id: String
        let constructorArgs: ConstructorArgs
    }

    struct Contracts: Decodable {
        let webauthnVerifier: Contract
        let accountFactory: Factory
        let smartAccount: Wasm
        /// Absent until the escrow is deployed.
        let escrow: Contract?
    }

    let network: String
    let networkPassphrase: String
    let contracts: Contracts
}
