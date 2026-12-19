import Foundation
import HiyCore
import Observation

/// The first-launch, reinstall and new-device flow as a state machine (docs/flows/onboarding.md).
///
/// It has no UI and no platform code: the four dependencies are injected. Every action changes `state`
/// before its first `await`, so a second tap while the first is running finds the state already moved on
/// and does nothing. An action called in a state that does not allow it does nothing too.
///
/// The one rule the structure enforces: `registering` is entered from `offerCreate` and from nowhere
/// else, and `offerCreate` is entered only when the probe found no credential. A found credential never
/// reaches registration, whatever happens to its descriptor.
@MainActor
@Observable
public final class OnboardingMachine {
    public private(set) var state: OnboardingState = .launching
    public private(set) var crossCheck: CrossCheckStatus = .idle
    public private(set) var displayName: String?
    /// Every state the machine has been in, oldest first. For tests and diagnostics.
    public private(set) var history: [OnboardingState] = [.launching]

    private let probe: any CredentialProbe
    private let registrar: any PasskeyRegistrar
    private let store: any DescriptorStore
    private let deriver: any AddressDeriver
    private let profile: any ProfileStore
    private let configuration: OnboardingConfiguration
    private let sleep: @Sendable (Duration) async throws -> Void
    private let now: @Sendable () -> Date
    private let log: OnboardingLog

    private var started = false
    private var registration: PasskeyRegistration?
    private var pendingDescriptor: WalletDescriptor?
    private var crossCheckTask: Task<Void, Never>?

    public init(
        probe: any CredentialProbe,
        registrar: any PasskeyRegistrar,
        store: any DescriptorStore,
        deriver: any AddressDeriver,
        profile: any ProfileStore,
        configuration: OnboardingConfiguration,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        now: @escaping @Sendable () -> Date = { Date() },
        log: @escaping OnboardingLog = { _ in }
    ) {
        self.probe = probe
        self.registrar = registrar
        self.store = store
        self.deriver = deriver
        self.profile = profile
        self.configuration = configuration
        self.sleep = sleep
        self.now = now
        self.log = log
    }

    /// Money may move only from a `ready` wallet whose address the relay has not contradicted.
    public var canSend: Bool {
        if case .ready = state { return crossCheck != .mismatched }
        return false
    }

    // MARK: Actions

    /// T1 and T2, then whatever follows. Returns when the flow rests: waiting for the user, or finished.
    public func start() async {
        guard !started, state == .launching else { return }
        started = true
        // A descriptor already on this device is the wallet: no passkey sheet on a normal launch (T1).
        if let descriptor = await loadDescriptor() {
            switch verdict(descriptor, expecting: nil) {
            case .valid: return enterReady(descriptor)
            case .mismatch(let local): return transition(.fatalAddressMismatch(local: local, other: descriptor.cAddress, source: .storedDescriptor))
            case .conflict, .unreadable: break
            }
        }
        await probeExisting()
    }

    /// T13: the user tapped "Create my wallet".
    public func createWallet() async {
        guard case .offerCreate = state else { return log("createWallet ignored in \(state)") }
        transition(.registering)
        let result: PasskeyRegistration
        do {
            result = try await registrar.register()
        } catch {
            return handle(registrationFailure: error)
        }
        guard result.credentialID.isEmpty == false, result.publicKey65.count == 65, result.publicKey65.first == 0x04 else {
            log("registration returned an unusable credential")
            return transition(.offerCreate(problem: .registrationFailed("Couldn't create your wallet. Please try again.")))
        }
        registration = result
        await deriveAddress()
    }

    /// Retry on whichever screen offers it: T19, T20, T23, T26, T29, T30. Does nothing elsewhere.
    public func retry() async {
        switch state {
        case .iCloudKeychainOff, .passcodeRequired, .descriptorConflict: await probeExisting()
        case .derivationFailed: await deriveAddress()
        case .saveFailed: await saveDescriptor()
        case .waitingForICloud(let credentialID, stalled: true): await waitForDescriptor(credentialID: credentialID)
        default: log("retry ignored in \(state)")
        }
    }

    /// T27: the optional name. Whitespace is trimmed; nothing left means skipped.
    public func submitName(_ name: String) {
        guard case .askName = state, let descriptor = pendingDescriptor else { return log("submitName ignored in \(state)") }
        let trimmed = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(configuration.maximumNameLength))
        if !trimmed.isEmpty {
            profile.saveDisplayName(trimmed)
            displayName = trimmed
        }
        finishOnboarding(descriptor)
    }

    /// T27: the user skipped the question.
    public func skipName() {
        guard case .askName = state, let descriptor = pendingDescriptor else { return log("skipName ignored in \(state)") }
        finishOnboarding(descriptor)
    }

    /// Asks the relay again, for a `ready` wallet. Call it before a send when the last answer was `unavailable`.
    public func retryCrossCheck() async {
        guard case .ready(let descriptor) = state else { return }
        startCrossCheck(descriptor)
        await settle()
    }

    /// Waits for the background cross-check to finish. For tests, and for a send that wants a fresh answer.
    public func settle() async {
        await crossCheckTask?.value
    }

    // MARK: Probing

    /// T3 to T8.
    private func probeExisting() async {
        transition(.probing)
        switch await probe.findExisting() {
        case .none:
            transition(.offerCreate(problem: nil))
        case .error(let reason):
            log("probe failed, offering to create: \(reason)")
            transition(.offerCreate(problem: nil))
        case .found(let credentialID):
            if let descriptor = await loadDescriptor(), applyFound(descriptor, credentialID: credentialID) { return }
            await waitForDescriptor(credentialID: credentialID)
        }
    }

    /// Acts on a descriptor for a found credential. Returns false when it cannot be used yet (keep waiting).
    private func applyFound(_ descriptor: WalletDescriptor, credentialID: Data) -> Bool {
        switch verdict(descriptor, expecting: credentialID) {
        case .valid: enterReady(descriptor)
        case .conflict: transition(.descriptorConflict(foundCredentialID: credentialID, storedCredentialID: descriptor.credentialID))
        case .mismatch(let local): transition(.fatalAddressMismatch(local: local, other: descriptor.cAddress, source: .storedDescriptor))
        case .unreadable: return false
        }
        return true
    }

    /// T4, T9 to T12, T30. Looks again after each wait of the schedule; `stalled` after the last one.
    private func waitForDescriptor(credentialID: Data) async {
        transition(.waitingForICloud(credentialID: credentialID, stalled: false))
        for delay in configuration.waitSchedule {
            do { try await sleep(delay) } catch { return }
            guard case .waitingForICloud = state else { return }
            if let descriptor = await loadDescriptor(), applyFound(descriptor, credentialID: credentialID) { return }
        }
        transition(.waitingForICloud(credentialID: credentialID, stalled: true))
    }

    // MARK: Creating

    /// T15 to T18.
    private func handle(registrationFailure failure: RegistrationFailure) {
        switch failure {
        case .userCancelled: transition(.offerCreate(problem: nil))
        case .keychainUnavailable: transition(.iCloudKeychainOff)
        case .noPasscode: transition(.passcodeRequired)
        case .other(let detail):
            log("registration failed: \(detail)")
            transition(.offerCreate(problem: .registrationFailed("Couldn't create your wallet. Please try again.")))
        }
    }

    /// T14, T21, T22, T23.
    private func deriveAddress() async {
        guard let registration else { return }
        transition(.derivingAddress)
        let address: StellarAddress
        let descriptor: WalletDescriptor
        do {
            address = try deriver.derive(publicKey65: registration.publicKey65, credentialID: registration.credentialID)
            descriptor = try WalletDescriptor(
                credentialID: registration.credentialID, publicKey65: registration.publicKey65,
                cAddress: address, network: configuration.networkName, createdAt: now())
        } catch {
            log("address derivation failed: \(error)")
            return transition(.derivationFailed)
        }
        pendingDescriptor = descriptor
        transition(.savingDescriptor)
        startCrossCheck(descriptor)
        await saveDescriptor()
    }

    /// T24, T25, T26: written once, before any question is asked.
    private func saveDescriptor() async {
        guard let descriptor = pendingDescriptor else { return }
        if state != .savingDescriptor { transition(.savingDescriptor) }
        do {
            try await store.save(descriptor)
        } catch DescriptorStoreError.alreadyExists {
            return await settleAgainstStored(descriptor)
        } catch {
            log("saving the descriptor failed: \(error)")
            return transition(.saveFailed)
        }
        guard state == .savingDescriptor else { return }
        registration = nil
        transition(.askName)
    }

    /// `save` found a descriptor already there: ours saved a moment ago (fine), or another wallet (fail closed).
    private func settleAgainstStored(_ ours: WalletDescriptor) async {
        guard let stored = await loadDescriptor() else { return transition(.saveFailed) }
        guard stored == ours else {
            return transition(.descriptorConflict(foundCredentialID: ours.credentialID, storedCredentialID: stored.credentialID))
        }
        guard state == .savingDescriptor else { return }
        registration = nil
        transition(.askName)
    }

    private func finishOnboarding(_ descriptor: WalletDescriptor) {
        pendingDescriptor = nil
        if case .askName = state { transition(.ready(descriptor)) }
    }

    // MARK: Descriptor checks

    private enum Verdict {
        case valid
        case conflict
        case mismatch(local: StellarAddress)
        /// Cannot be checked: treated like a descriptor that has not arrived.
        case unreadable
    }

    private func verdict(_ descriptor: WalletDescriptor, expecting credentialID: Data?) -> Verdict {
        if let credentialID, descriptor.credentialID != credentialID { return .conflict }
        guard descriptor.network == configuration.networkName else {
            log("descriptor is for another network")
            return .unreadable
        }
        guard let local = try? deriver.derive(publicKey65: descriptor.publicKey65, credentialID: descriptor.credentialID) else {
            log("descriptor address could not be derived")
            return .unreadable
        }
        return local == descriptor.cAddress ? .valid : .mismatch(local: local)
    }

    /// A descriptor that cannot be read is the same as one that is missing, and is logged.
    private func loadDescriptor() async -> WalletDescriptor? {
        do { return try await store.load() } catch {
            log("loading the descriptor failed: \(error)")
            return nil
        }
    }

    // MARK: Ready and the cross-check

    private func enterReady(_ descriptor: WalletDescriptor) {
        displayName = profile.loadDisplayName()
        transition(.ready(descriptor))
        startCrossCheck(descriptor)
    }

    /// T28. Runs beside the flow. It only ever agrees or disagrees; the address in use stays the local one.
    private func startCrossCheck(_ descriptor: WalletDescriptor) {
        crossCheckTask?.cancel()
        crossCheck = .running
        let deriver = deriver
        crossCheckTask = Task { [weak self] in
            let result = await deriver.crossCheck(local: descriptor.cAddress, publicKey65: descriptor.publicKey65, credentialID: descriptor.credentialID)
            guard !Task.isCancelled else { return }
            self?.apply(crossCheck: result, for: descriptor)
        }
    }

    private func apply(crossCheck result: CrossCheckResult, for descriptor: WalletDescriptor) {
        switch result {
        case .match:
            crossCheck = .matched
        case .unavailable(let reason):
            log("relay cross-check unavailable: \(reason)")
            crossCheck = .unavailable(reason)
        case .mismatch(let relay):
            crossCheck = .mismatched
            switch state {
            case .savingDescriptor, .saveFailed, .askName, .ready:
                transition(.fatalAddressMismatch(local: descriptor.cAddress, other: relay, source: .relay))
            default:
                break
            }
        }
    }

    private func transition(_ next: OnboardingState) {
        state = next
        history.append(next)
    }
}
