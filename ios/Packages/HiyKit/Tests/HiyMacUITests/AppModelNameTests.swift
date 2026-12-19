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

    func testTheMacNameIsOnlyASuggestionAndTheQuestionIsStillAsked() async throws {
        let (model, machine, profile) = try await newWalletAtTheNameStep(accountName: "Kemi Adeyemi")
        await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        XCTAssertTrue(isAskingForAName(machine), "the name screen is always shown (W5)")
        XCTAssertEqual(model.suggestedName, "Kemi Adeyemi")
        XCTAssertNil(profile.loadDisplayName(), "nothing is saved until the person confirms")
        machine.submitName("Kemi")
        XCTAssertEqual(profile.loadDisplayName(), "Kemi", "the edited name wins")
    }

    func testTheSuggestionCanBeSkipped() async throws {
        let (model, machine, profile) = try await newWalletAtTheNameStep(accountName: "Kemi Adeyemi")
        await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        machine.skipName()
        XCTAssertNil(profile.loadDisplayName(), "skipping saves no name, not the Mac name")
        XCTAssertNotNil(machine.state.descriptor)
    }

    func testWithoutAMacNameTheSuggestionIsEmpty() async throws {
        let (model, machine, profile) = try await newWalletAtTheNameStep(accountName: nil)
        await model.onboardingStateChanged(from: .savingDescriptor, to: .askName)
        XCTAssertTrue(isAskingForAName(machine))
        XCTAssertEqual(model.suggestedName, "")
        XCTAssertNil(profile.loadDisplayName())
    }

    func testABlankMacNameIsNoSuggestion() async throws {
        for blank in ["", "   ", "\n"] {
            let (model, _, _) = try await newWalletAtTheNameStep(accountName: blank)
            XCTAssertEqual(model.suggestedName, "", "'\(blank)' is not a name")
        }
    }

    func testTheSuggestionIsTrimmedAndCapped() async throws {
        let long = String(repeating: "a", count: 200)
        let (model, _, _) = try await newWalletAtTheNameStep(accountName: "  \(long)  ")
        XCTAssertEqual(model.suggestedName, String(long.prefix(OnboardingConfiguration(networkName: "testnet").maximumNameLength)))
    }
}
