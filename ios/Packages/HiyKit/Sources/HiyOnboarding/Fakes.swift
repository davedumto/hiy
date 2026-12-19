import Foundation
import HiyCore

// Fakes for tests, previews and the debug build. Each records what it was asked and answers from a script.
// They are `@unchecked Sendable` behind one lock each: the machine calls them from one task at a time, and
// the lock makes the tests' own reads safe.

/// A value behind a lock.
public final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    public init(_ value: Value) { self.value = value }

    public func withLock<R>(_ body: (inout Value) throws -> R) rethrows -> R {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}

/// Holds a fake call until the test opens it, so a test can decide what happens first.
public final class Gate: @unchecked Sendable {
    private let state = Locked<(isOpen: Bool, waiters: [CheckedContinuation<Void, Never>])>((false, []))

    public init() {}

    public func wait() async {
        await withCheckedContinuation { continuation in
            let mustResumeNow = state.withLock { state -> Bool in
                if state.isOpen { return true }
                state.waiters.append(continuation)
                return false
            }
            if mustResumeNow { continuation.resume() }
        }
    }

    public func open() {
        let waiters = state.withLock { state -> [CheckedContinuation<Void, Never>] in
            state.isOpen = true
            defer { state.waiters = [] }
            return state.waiters
        }
        for waiter in waiters { waiter.resume() }
    }
}

public final class FakeCredentialProbe: CredentialProbe {
    private let results: Locked<[ProbeResult]>
    private let fallback: ProbeResult
    public let calls = Locked(0)

    /// Answers `results` in order, then `fallback` forever.
    public init(_ results: [ProbeResult] = [], then fallback: ProbeResult = .none) {
        self.results = Locked(results)
        self.fallback = fallback
    }

    public func findExisting() async -> ProbeResult {
        calls.withLock { $0 += 1 }
        return results.withLock { $0.isEmpty ? fallback : $0.removeFirst() }
    }
}

public final class FakePasskeyRegistrar: PasskeyRegistrar {
    private let results: Locked<[Result<PasskeyRegistration, RegistrationFailure>]>
    private let fallback: Result<PasskeyRegistration, RegistrationFailure>
    public let calls = Locked(0)

    public init(
        _ results: [Result<PasskeyRegistration, RegistrationFailure>] = [],
        then fallback: Result<PasskeyRegistration, RegistrationFailure> = .failure(.other("no scripted result"))
    ) {
        self.results = Locked(results)
        self.fallback = fallback
    }

    public func register() async throws(RegistrationFailure) -> PasskeyRegistration {
        calls.withLock { $0 += 1 }
        let next = results.withLock { $0.isEmpty ? fallback : $0.removeFirst() }
        return try next.get()
    }
}

public final class FakeDescriptorStore: DescriptorStore {
    public let stored: Locked<WalletDescriptor?>
    /// What `load` and `save` do next, in order: `nil` means behave normally.
    public let loadFailures: Locked<[DescriptorStoreError?]> = Locked([])
    public let saveFailures: Locked<[DescriptorStoreError?]> = Locked([])
    public let loadCalls = Locked(0)
    public let saveCalls = Locked(0)
    /// Runs before each load (1-based call number): lets a test make a descriptor "arrive" part-way through a wait.
    public let beforeLoad: Locked<(@Sendable (Int, FakeDescriptorStore) -> Void)?> = Locked(nil)
    /// When set, `save` waits for it before doing anything.
    public let saveGate: Locked<Gate?> = Locked(nil)

    public init(_ descriptor: WalletDescriptor? = nil) {
        stored = Locked(descriptor)
    }

    public func load() async throws -> WalletDescriptor? {
        let call = loadCalls.withLock { $0 += 1; return $0 }
        beforeLoad.withLock { $0 }?(call, self)
        if let failure = loadFailures.withLock({ $0.isEmpty ? nil : $0.removeFirst() }) { throw failure }
        return stored.withLock { $0 }
    }

    public func save(_ descriptor: WalletDescriptor) async throws {
        saveCalls.withLock { $0 += 1 }
        await saveGate.withLock { $0 }?.wait()
        if let failure = saveFailures.withLock({ $0.isEmpty ? nil : $0.removeFirst() }) { throw failure }
        try stored.withLock { current in
            if current != nil { throw DescriptorStoreError.alreadyExists }
            current = descriptor
        }
    }
}

public final class FakeAddressDeriver: AddressDeriver {
    /// What `derive` returns (default: the real derivation is not run).
    public let derived: Locked<Result<StellarAddress, DeriveFailure>>
    public let crossCheckResult: Locked<CrossCheckResult>
    public let deriveFailures: Locked<Int> = Locked(0)
    public let deriveCalls = Locked(0)
    public let crossCheckCalls = Locked(0)
    /// When set, `crossCheck` waits for it before answering.
    public let crossCheckGate: Locked<Gate?> = Locked(nil)

    public struct DeriveFailure: Error, Equatable, Sendable { public init() {} }

    public init(derived: StellarAddress, crossCheck: CrossCheckResult = .match) {
        self.derived = Locked(.success(derived))
        crossCheckResult = Locked(crossCheck)
    }

    public func derive(publicKey65: Data, credentialID: Data) throws -> StellarAddress {
        deriveCalls.withLock { $0 += 1 }
        let shouldFail = deriveFailures.withLock { remaining -> Bool in
            guard remaining > 0 else { return false }
            remaining -= 1
            return true
        }
        if shouldFail { throw DeriveFailure() }
        return try derived.withLock { try $0.get() }
    }

    public func crossCheck(local: StellarAddress, publicKey65: Data, credentialID: Data) async -> CrossCheckResult {
        crossCheckCalls.withLock { $0 += 1 }
        await crossCheckGate.withLock { $0 }?.wait()
        return crossCheckResult.withLock { $0 }
    }
}

public final class InMemoryProfileStore: ProfileStore {
    public let name: Locked<String?>

    public init(name: String? = nil) { self.name = Locked(name) }

    public func loadDisplayName() -> String? { name.withLock { $0 } }
    public func saveDisplayName(_ name: String) { self.name.withLock { $0 = name } }
}

/// A Keychain in a dictionary: it keeps every attribute set it was given so tests can assert them.
public final class InMemoryKeychainBackend: KeychainBackend {
    public let items = Locked<[Data]>([])
    public let addedAttributes = Locked<[[String: Any]]>([])
    public let queries = Locked<[[String: Any]]>([])
    /// Forced answers, consumed in order: `nil` means behave normally.
    public let addStatuses: Locked<[OSStatus?]> = Locked([])
    public let copyStatuses: Locked<[OSStatus?]> = Locked([])

    public init() {}

    public func add(_ attributes: [String: Any]) -> OSStatus {
        addedAttributes.withLock { $0.append(attributes) }
        if let forced = addStatuses.withLock({ $0.isEmpty ? nil : $0.removeFirst() }) { return forced }
        if items.withLock({ !$0.isEmpty }) { return errSecDuplicateItem }
        guard let data = attributes[kSecValueData as String] as? Data else { return errSecParam }
        items.withLock { $0.append(data) }
        return errSecSuccess
    }

    public func copyData(matching query: [String: Any]) -> (status: OSStatus, data: Data?) {
        queries.withLock { $0.append(query) }
        if let forced = copyStatuses.withLock({ $0.isEmpty ? nil : $0.removeFirst() }) { return (forced, nil) }
        guard let first = items.withLock({ $0.first }) else { return (errSecItemNotFound, nil) }
        return (errSecSuccess, first)
    }
}
