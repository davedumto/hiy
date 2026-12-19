import HiyTestSupport
import XCTest
@testable import HiyCore

final class NetworkConfigTests: XCTestCase {
    /// The copy HiyCore bundles, read from the package sources so tests can edit it.
    private func bundledJSON() throws -> [String: Any] {
        let url = try RepoFiles.packageRoot().appendingPathComponent("Sources/HiyCore/Resources/testnet.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    /// Edits a path in the bundled JSON and re-serializes it.
    private func mutated(_ edit: (inout [String: Any]) -> Void) throws -> Data {
        var json = try bundledJSON()
        edit(&json)
        return try JSONSerialization.data(withJSONObject: json)
    }

    private func updateContract(_ json: inout [String: Any], _ name: String, _ change: (inout [String: Any]) -> Void) {
        var contracts = json["contracts"] as! [String: Any]
        var contract = contracts[name] as! [String: Any]
        change(&contract)
        contracts[name] = contract
        json["contracts"] = contracts
    }

    func testBundledTestnetLoads() throws {
        let config = try NetworkConfig.bundledTestnet()
        XCTAssertEqual(config.name, "testnet")
        XCTAssertEqual(config.passphrase, "Test SDF Network ; September 2015")
        XCTAssertEqual(config.usdcContract.kind, .contract)
        XCTAssertEqual(config.webauthnVerifier.kind, .contract)
        XCTAssertEqual(config.accountFactory.kind, .contract)
        XCTAssertEqual(config.usdcIssuer.kind, .account)
        XCTAssertEqual(config.accountWasmHash.count, 32)
    }

    // One test per golden-vector input the configuration must agree with.

    func testVectorNetworkPassphrase() throws {
        XCTAssertEqual(try NetworkConfig.bundledTestnet().passphrase, try AuthDigestVector().string("network.passphrase"))
    }

    func testVectorVerifierContract() throws {
        XCTAssertEqual(try NetworkConfig.bundledTestnet().webauthnVerifier.string, try AuthDigestVector().string("inputs.verifierContract"))
    }

    func testVectorFactoryContract() throws {
        XCTAssertEqual(try NetworkConfig.bundledTestnet().accountFactory.string, try AuthDigestVector().string("inputs.factoryContract"))
    }

    func testVectorUSDCContract() throws {
        XCTAssertEqual(try NetworkConfig.bundledTestnet().usdcContract.string, try AuthDigestVector().string("inputs.usdcSac"))
    }

    func testVectorUSDCIssuer() throws {
        XCTAssertEqual(try NetworkConfig.bundledTestnet().usdcIssuer.string, try AuthDigestVector().string("inputs.usdcIssuer"))
    }

    func testVectorAccountWasmHash() throws {
        XCTAssertEqual(try NetworkConfig.bundledTestnet().accountWasmHash.hexString, try AuthDigestVector().string("inputs.accountWasmHash"))
    }

    /// The bundled file is a copy. If `contracts/deployments/testnet.json` is redeployed, this fails
    /// until the copy in HiyCore/Resources is refreshed.
    func testBundledCopyIsByteIdenticalToTheDeploymentsFile() throws {
        let canonical = try Data(contentsOf: RepoFiles.repoFile("contracts/deployments/testnet.json"))
        let bundled = try Data(contentsOf: RepoFiles.packageRoot().appendingPathComponent("Sources/HiyCore/Resources/testnet.json"))
        XCTAssertEqual(bundled, canonical, "run: cp contracts/deployments/testnet.json ios/Packages/HiyKit/Sources/HiyCore/Resources/testnet.json")
    }

    // MARK: The escrow contract (optional until it is deployed)

    private let escrowAddress = "CCM3EVGB5DITF7JNCCWOPG3IWUDAI3EMQAFHGCKQVWPVTVPYS74AITZE"

    /// The bundled config carries the escrow exactly when `contracts/deployments/testnet.json` lists one.
    func testTheBundledTestnetEscrowIsTheDeployedOne() throws {
        let canonical = try XCTUnwrap(JSONSerialization.jsonObject(with: try Data(contentsOf: RepoFiles.repoFile("contracts/deployments/testnet.json"))) as? [String: Any])
        let escrow = (canonical["contracts"] as? [String: Any])?["escrow"] as? [String: Any]
        let expected = escrow?["id"] as? String
        XCTAssertEqual(try NetworkConfig.bundledTestnet().escrowContract?.string, expected)
        if let expected { XCTAssertEqual(try NetworkConfig.bundledTestnet().escrowContract?.kind, .contract, expected) }
    }

    func testAConfigWithoutAnEscrowKeyDecodesWithNil() throws {
        let data = try mutated { json in
            var contracts = json["contracts"] as! [String: Any]
            contracts["escrow"] = nil
            json["contracts"] = contracts
        }
        let config = try NetworkConfig.testnet(deploymentsJSON: data)
        XCTAssertNil(config.escrowContract)
        XCTAssertEqual(config.usdcContract.string, NetworkConfig.circleTestnetUSDCContract)
    }

    func testAConfigWithAnEscrowDecodesIt() throws {
        let data = try mutated { json in
            var contracts = json["contracts"] as! [String: Any]
            contracts["escrow"] = ["id": escrowAddress, "wasmHash": String(repeating: "ab", count: 32)]
            json["contracts"] = contracts
        }
        let config = try NetworkConfig.testnet(deploymentsJSON: data)
        XCTAssertEqual(config.escrowContract?.string, escrowAddress)
        XCTAssertEqual(config.escrowContract?.kind, .contract)
        // Everything else is read exactly as before.
        XCTAssertEqual(config.accountFactory, try NetworkConfig.bundledTestnet().accountFactory)
    }

    func testANullEscrowIsAbsent() throws {
        let data = try mutated { json in
            var contracts = json["contracts"] as! [String: Any]
            contracts["escrow"] = NSNull()
            json["contracts"] = contracts
        }
        XCTAssertNil(try NetworkConfig.testnet(deploymentsJSON: data).escrowContract)
    }

    func testAnEscrowThatIsNotAContractIsRejected() throws {
        for (label, id, expectedField) in [("an account", NetworkConfig.circleTestnetUSDCIssuer, "escrowContract"), ("garbage", "CNOPE", "escrow.id"), ("empty", "", "escrow.id")] {
            let data = try mutated { json in
                var contracts = json["contracts"] as! [String: Any]
                contracts["escrow"] = ["id": id]
                json["contracts"] = contracts
            }
            XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: data), label) { error in
                guard case .invalidAddress(let field, _)? = error as? NetworkConfigError else { return XCTFail("\(label): \(error)") }
                XCTAssertEqual(field, expectedField, label)
            }
        }
    }

    func testAnEscrowWithoutAnIdIsMalformed() throws {
        let data = try mutated { json in
            var contracts = json["contracts"] as! [String: Any]
            contracts["escrow"] = ["wasmHash": "x"]
            json["contracts"] = contracts
        }
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: data)) {
            guard case .malformedDeployments? = $0 as? NetworkConfigError else { return XCTFail("\($0)") }
        }
    }

    func testTheInitialiserAcceptsAnEscrowAndRejectsANonContract() throws {
        let good = try NetworkConfig.bundledTestnet()
        func make(_ escrow: StellarAddress?) throws -> NetworkConfig {
            try NetworkConfig(
                name: good.name, passphrase: good.passphrase, usdcIssuer: good.usdcIssuer, usdcContract: good.usdcContract,
                webauthnVerifier: good.webauthnVerifier, accountFactory: good.accountFactory, accountWasmHash: good.accountWasmHash,
                escrowContract: escrow)
        }
        XCTAssertEqual(try make(StellarAddress(escrowAddress)).escrowContract?.string, escrowAddress)
        XCTAssertNil(try make(nil).escrowContract)
        XCTAssertThrowsError(try make(good.usdcIssuer)) {
            XCTAssertEqual($0 as? NetworkConfigError, .invalidAddress(field: "escrowContract", error: .wrongKind(expected: .contract, actual: .account)))
        }
    }

    func testTheEscrowIsPartOfEquality() throws {
        let good = try NetworkConfig.bundledTestnet()
        let withEscrow = try NetworkConfig(
            name: good.name, passphrase: good.passphrase, usdcIssuer: good.usdcIssuer, usdcContract: good.usdcContract,
            webauthnVerifier: good.webauthnVerifier, accountFactory: good.accountFactory, accountWasmHash: good.accountWasmHash,
            escrowContract: StellarAddress(escrowAddress))
        XCTAssertNotEqual(good, withEscrow)
    }

    func testCanonicalUSDCIsNeverTheMainnetIssuer() {
        XCTAssertNotEqual(NetworkConfig.circleTestnetUSDCIssuer, NetworkConfig.mainnetUSDCIssuer)
    }

    func testRejectsMainnetUSDCIssuerOnTestnet() throws {
        let good = try NetworkConfig.bundledTestnet()
        XCTAssertThrowsError(
            try NetworkConfig(
                name: "testnet", passphrase: good.passphrase,
                usdcIssuer: try StellarAddress(NetworkConfig.mainnetUSDCIssuer), usdcContract: good.usdcContract,
                webauthnVerifier: good.webauthnVerifier, accountFactory: good.accountFactory, accountWasmHash: good.accountWasmHash)
        ) { XCTAssertEqual($0 as? NetworkConfigError, .mainnetUSDCIssuerOnTestnet) }
    }

    func testRejectsWrongAddressKinds() throws {
        let good = try NetworkConfig.bundledTestnet()
        XCTAssertThrowsError(
            try NetworkConfig(
                name: "testnet", passphrase: good.passphrase, usdcIssuer: good.usdcIssuer, usdcContract: good.usdcContract,
                webauthnVerifier: good.usdcIssuer, accountFactory: good.accountFactory, accountWasmHash: good.accountWasmHash)
        ) {
            XCTAssertEqual($0 as? NetworkConfigError, .invalidAddress(field: "webauthnVerifier", error: .wrongKind(expected: .contract, actual: .account)))
        }
        XCTAssertThrowsError(
            try NetworkConfig(
                name: "testnet", passphrase: good.passphrase, usdcIssuer: good.usdcContract, usdcContract: good.usdcContract,
                webauthnVerifier: good.webauthnVerifier, accountFactory: good.accountFactory, accountWasmHash: good.accountWasmHash)
        ) {
            XCTAssertEqual($0 as? NetworkConfigError, .invalidAddress(field: "usdcIssuer", error: .wrongKind(expected: .account, actual: .contract)))
        }
    }

    func testRejectsWrongNetwork() throws {
        let mainnet = try mutated { $0["network"] = "mainnet" }
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: mainnet)) {
            XCTAssertEqual($0 as? NetworkConfigError, .unsupportedNetwork("mainnet"))
        }
        let wrongPassphrase = try mutated { $0["networkPassphrase"] = "Public Global Stellar Network ; September 2015" }
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: wrongPassphrase)) {
            XCTAssertEqual($0 as? NetworkConfigError, .unsupportedNetwork("testnet"))
        }
    }

    func testRejectsMalformedJSONAndMissingKeys() throws {
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: Data("nope".utf8))) {
            guard case .malformedDeployments = $0 as? NetworkConfigError else { return XCTFail("\($0)") }
        }
        let missing = try mutated { $0.removeValue(forKey: "contracts") }
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: missing)) {
            guard case .malformedDeployments = $0 as? NetworkConfigError else { return XCTFail("\($0)") }
        }
    }

    func testRejectsCorruptContractIDs() throws {
        let corrupted = try mutated {
            updateContract(&$0, "webauthnVerifier") { contract in
                var id = Array(contract["id"] as! String)
                id[10] = id[10] == "A" ? "B" : "A"
                contract["id"] = String(id)
            }
        }
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: corrupted)) {
            XCTAssertEqual($0 as? NetworkConfigError, .invalidAddress(field: "webauthnVerifier.id", error: .invalidChecksum))
        }
    }

    func testRejectsBadWasmHashes() throws {
        for bad in ["abcd", String(repeating: "A", count: 64), String(repeating: "g", count: 64), ""] {
            let json = try mutated { root in
                updateContract(&root, "smartAccount") { $0["wasmHash"] = bad }
                updateContract(&root, "accountFactory") { $0["constructorArgs"] = ["account_wasm_hash": bad] }
            }
            XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: json), bad) {
                XCTAssertEqual($0 as? NetworkConfigError, .invalidWasmHash(field: "smartAccount.wasmHash"), bad)
            }
        }
    }

    func testRejectsFactoryWasmHashMismatch() throws {
        let json = try mutated {
            updateContract(&$0, "accountFactory") { $0["constructorArgs"] = ["account_wasm_hash": String(repeating: "0", count: 64)] }
        }
        XCTAssertThrowsError(try NetworkConfig.testnet(deploymentsJSON: json)) {
            XCTAssertEqual($0 as? NetworkConfigError, .factoryWasmHashMismatch)
        }
    }
}
