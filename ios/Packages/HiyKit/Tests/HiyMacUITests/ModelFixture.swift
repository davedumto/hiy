import CryptoKit
import HiyCore
import HiyOnboarding
import HiyStellar
import XCTest
@testable import HiyMacUI

struct ZeroBalance: BalanceReading {
    func balance(of holder: StellarAddress) async throws -> USDCAmount { try USDCAmount(parsing: "112") }
}

struct NoSend: SendService {
    func send(_ hiy: OutgoingHiy, idempotencyKey: String) async throws(SendFailure) -> SendReceipt {
        throw SendFailure(reason: .offline, message: "You're offline. Hiy will send when you're back.")
    }
}

/// A ready Mac model with a fixed balance and a send service that is offline, for screens that only need to draw.
@MainActor
enum ModelFixture {
    static func model(
        name: String? = "Kemi", tagStepDone: Bool = true, balance: any BalanceReading = ZeroBalance(),
        preferences: any PreferencesStore = MemoryPreferences(), now: @escaping @Sendable () -> Date = { Date() }, readInitialBalance: Bool = true,
        voiceRecorder: (@MainActor @Sendable () -> any VoiceRecorder)? = nil, faces: [Face] = []
    ) async throws -> AppModel {
        let address = try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: Data("snap".utf8))))
        let descriptor = try WalletDescriptor(
            credentialID: Data([1, 2, 3]), publicKey65: P256.Signing.PrivateKey().publicKey.x963Representation, cAddress: address,
            network: "testnet", createdAt: Date(timeIntervalSince1970: 1_766_000_000))
        let machine = OnboardingMachine(
            probe: FakeCredentialProbe([], then: .found(credentialID: Data([1, 2, 3]))), registrar: FakePasskeyRegistrar([]),
            store: FakeDescriptorStore(descriptor), deriver: FakeAddressDeriver(derived: address), profile: InMemoryProfileStore(name: name),
            configuration: OnboardingConfiguration(networkName: "testnet"))
        await machine.start()
        let model = AppModel(machine: machine, services: MacServices(
            balance: balance, makeSendService: { _ in NoSend() }, makeVoiceRecorder: voiceRecorder ?? { AVVoiceRecorder() }, preferences: preferences, faces: MemoryFaces(faces), now: now, copyToPasteboard: { _ in }, openSystemSettings: {}))
        if tagStepDone { model.skipTagStep() }
        if readInitialBalance {
            model.refreshBalance()
            await model.waitForBalance()
        }
        return model
    }
}
