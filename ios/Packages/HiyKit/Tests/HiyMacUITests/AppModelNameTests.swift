import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

private struct NameBalance: BalanceReading {
    func balance(of holder: StellarAddress) async throws -> USDCAmount { .zero }
}

/// The name question is asked only when the Mac account has no name to use (D-045).
@MainActor
final class AppModelNameTests: XCTestCase {
    private func newWalletAtTheNameStep(accountName: String?) async throws -> (AppModel, OnboardingMachine, InMemoryProfileStore) {
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let address = try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("name".utf8))))
        let profile = InMemoryProfileStore()
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .none),
            registrar: FakePasskeyRegistrar([.success(PasskeyRegistration(credentialID: Data([1, 2, 3, 4]), publicKey65: key))]),
            store: FakeDescriptorStore(), deriver: FakeAddressDeriver(derived: address), profile: profile,
            configuration: OnboardingConfiguration(networkName: "testnet"))
        let model = AppModel(machine: machine, services: MacServices(
            balance: NameBalance(), makeSendService: { _ in throw SendFailure(reason: .other, message: "no") },
            copyToPasteboard: { _ in }, openSystemSettings: {}, accountName: { accountName }, readyScreenDuration: .zero))
        await machine.start()
        await machine.createWallet()
        return (model, machine, profile)
    }

    private func isAskingForAName(_ machine: OnboardingMachine) -> Bool {
        if case .askName = machine.state { return true }
        return false
    }

    func testAMacNameIsUsedAndTheQuestionIsNotAsked() async throws {
        let (model, machine, profile) = try await newWalletAtTheNameStep(accountName: "Kemi Adeyemi")
        XCTAssertTrue(isAskingForAName(machine))
        await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        XCTAssertNotNil(machine.state.descriptor, "the wallet is ready without a question")
        XCTAssertFalse(isAskingForAName(machine))
        XCTAssertEqual(machine.displayName, "Kemi Adeyemi")
        XCTAssertEqual(profile.loadDisplayName(), "Kemi Adeyemi", "kept for the next launch")
        XCTAssertEqual(model.avatarInitial, "K")
    }

    func testWithoutAMacNameTheQuestionIsAsked() async throws {
        let (model, machine, profile) = try await newWalletAtTheNameStep(accountName: nil)
        await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        XCTAssertTrue(isAskingForAName(machine), "nothing to use, so the user is asked")
        XCTAssertNil(profile.loadDisplayName())
    }

    func testABlankMacNameCountsAsNoName() async throws {
        for blank in ["", "   ", "\n"] {
            let (model, machine, _) = try await newWalletAtTheNameStep(accountName: blank)
            await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
            XCTAssertTrue(isAskingForAName(machine), "'\(blank)' is not a name")
        }
    }

    func testAMacNameIsTrimmedAndCapped() async throws {
        let long = String(repeating: "a", count: 200)
        let (model, machine, _) = try await newWalletAtTheNameStep(accountName: "  \(long)  ")
        await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        XCTAssertEqual(machine.displayName, String(long.prefix(OnboardingConfiguration(networkName: "testnet").maximumNameLength)))
    }

    func testTheQuestionIsNotSkippedForOtherStates() async throws {
        let (model, machine, _) = try await newWalletAtTheNameStep(accountName: "Kemi")
        await model.onboardingStateChanged(from: .launching, to: .probing)
        XCTAssertTrue(isAskingForAName(machine), "only the name step uses the Mac name")
    }
}
