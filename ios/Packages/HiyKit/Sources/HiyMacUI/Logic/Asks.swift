import Foundation
import HiyCore
import HiyStellar

/// One ask from this wallet's point of view (D-077): asked by it, or asked of it.
public struct Ask: Identifiable, Equatable, Sendable {
    public enum Role: Equatable, Sendable {
        /// This wallet asked someone for money.
        case asker
        /// Someone asked this wallet for money.
        case payer
    }

    public let id: String
    public let role: Role
    /// The other side.
    public let counterpart: StellarAddress
    public let amount: USDCAmount
    public let reason: String
    public let state: AskState
    public let createdAt: Date
    public let paidTxHash: String?

    public init(id: String, role: Role, counterpart: StellarAddress, amount: USDCAmount, reason: String, state: AskState, createdAt: Date, paidTxHash: String?) {
        self.id = id
        self.role = role
        self.counterpart = counterpart
        self.amount = amount
        self.reason = reason
        self.state = state
        self.createdAt = createdAt
        self.paidTxHash = paidTxHash
    }

    /// The relay's record seen from `account`; nil when the account is neither side.
    public init?(_ record: AskRecord, as account: StellarAddress) {
        let role: Role
        let counterpart: StellarAddress
        if record.asker == account { role = .asker; counterpart = record.payer } else if record.payer == account { role = .payer; counterpart = record.asker } else { return nil }
        self.init(
            id: record.id, role: role, counterpart: counterpart, amount: record.amount, reason: record.reason, state: record.state,
            createdAt: Date(timeIntervalSince1970: TimeInterval(record.createdAt)), paidTxHash: record.paidTxHash)
    }
}

/// Why an ask action did not go through, in the words of the screen.
public struct AskFailure: Error, Equatable, Sendable {
    public let message: String
    public let cancelled: Bool
    public init(message: String, cancelled: Bool = false) {
        self.message = message
        self.cancelled = cancelled
    }
}

/// Asks, as the Mac uses them. The screens use this and never the relay.
public protocol AsksRepository: Sendable {
    func asks(for account: StellarAddress) async throws -> [Ask]
    func create(to payer: StellarAddress, amount: USDCAmount, reason: String, idempotencyKey: String, as account: StellarAddress) async throws(AskFailure) -> Ask
    func cancel(id: String, as account: StellarAddress) async throws(AskFailure)
    func decline(id: String, as account: StellarAddress) async throws(AskFailure)
}

/// What the app uses when there is no network service behind asks (tests, previews).
public struct NoAsks: AsksRepository {
    public init() {}
    public func asks(for account: StellarAddress) async throws -> [Ask] { [] }
    public func create(to payer: StellarAddress, amount: USDCAmount, reason: String, idempotencyKey: String, as account: StellarAddress) async throws(AskFailure) -> Ask {
        throw AskFailure(message: Copy.text("error.hiy.unavailable"))
    }
    public func cancel(id: String, as account: StellarAddress) async throws(AskFailure) { throw AskFailure(message: Copy.text("error.hiy.unavailable")) }
    public func decline(id: String, as account: StellarAddress) async throws(AskFailure) { throw AskFailure(message: Copy.text("error.hiy.unavailable")) }
}

/// Holds the session token in memory and opens a new session when there is none, it is about to end, or the relay says it is over.
/// Opening one is one Touch ID; every ask call after that is silent until the session ends (D-078).
public actor SessionKeeper {
    private let relay: RelayClient
    private let makeSigner: @Sendable () async throws -> RequestSigner
    private let now: @Sendable () -> Date
    private var session: RelaySession?
    private var opening: Task<RelaySession, any Error>?
    private var backoffUntil: Date?

    /// A session this close to its end is replaced before it is used.
    static let margin: UInt64 = 300

    public init(relay: RelayClient, makeSigner: @escaping @Sendable () async throws -> RequestSigner, now: @escaping @Sendable () -> Date = { Date() }) {
        self.relay = relay
        self.makeSigner = makeSigner
        self.now = now
    }

    /// After a Touch ID that was cancelled, background reads wait this long before asking again.
    static let backoff: TimeInterval = 15 * 60

    /// The token of a live session. With no live session this opens one, which is a Touch ID. A background read (`userInitiated: false`)
    /// does not ask again for a while after the person cancelled; something the person just did always asks.
    public func token(userInitiated: Bool) async throws -> String {
        if let session, session.expiresAt > UInt64(now().timeIntervalSince1970) + Self.margin { return session.token }
        if let opening { return try await opening.value.token }
        if !userInitiated, let backoffUntil, now() < backoffUntil { throw CancellationError() }
        let task = Task { [relay, makeSigner] in
            let signed = try await makeSigner().sign(.sessionOpen, subject: "session")
            return try await relay.openSession(signed: signed)
        }
        opening = task
        defer { opening = nil }
        do {
            let opened = try await task.value
            session = opened
            backoffUntil = nil
            return opened.token
        } catch {
            backoffUntil = now().addingTimeInterval(Self.backoff)
            throw error
        }
    }

    /// The relay refused the token: forget it so the next call opens a new session.
    public func forget(_ token: String) {
        if session?.token == token { session = nil }
    }
}

/// Runs a relay call with a live session token. If the relay says the session is over, one new session is opened and the call runs again.
public struct SessionAuthorizer: Sendable {
    private let sessions: SessionKeeper

    public init(sessions: SessionKeeper) { self.sessions = sessions }

    func run<T: Sendable>(userInitiated: Bool, _ call: @Sendable (String) async throws -> T) async throws -> T {
        let token = try await sessions.token(userInitiated: userInitiated)
        do { return try await call(token) } catch RelayError.server(_, "session_required", _, _) {
            await sessions.forget(token)
            return try await call(try await sessions.token(userInitiated: userInitiated))
        }
    }
}

/// The real asks: the relay, with a session opened by the wallet's own passkey.
public struct RelayAsks: AsksRepository {
    private let relay: RelayClient
    private let auth: SessionAuthorizer

    public init(relay: RelayClient, sessions: SessionKeeper) {
        self.relay = relay
        self.auth = SessionAuthorizer(sessions: sessions)
    }

    private func authorized<T: Sendable>(userInitiated: Bool, _ call: @Sendable (String) async throws -> T) async throws -> T {
        try await auth.run(userInitiated: userInitiated, call)
    }

    public func asks(for account: StellarAddress) async throws -> [Ask] {
        try await authorized(userInitiated: false) { [relay] token in try await relay.listAsks(token: token) }.compactMap { Ask($0, as: account) }
    }

    public func create(to payer: StellarAddress, amount: USDCAmount, reason: String, idempotencyKey: String, as account: StellarAddress) async throws(AskFailure) -> Ask {
        do {
            let record = try await authorized(userInitiated: true) { [relay] token in try await relay.createAsk(token: token, to: payer, amount: amount, reason: reason, idempotencyKey: idempotencyKey) }
            guard let ask = Ask(record, as: account) else { throw AskFailure(message: Copy.text("error.ask.failed")) }
            return ask
        } catch {
            throw Self.failure(for: error)
        }
    }

    public func cancel(id: String, as account: StellarAddress) async throws(AskFailure) {
        do { _ = try await authorized(userInitiated: true) { [relay] token in try await relay.cancelAsk(token: token, id: id) } } catch { throw Self.failure(for: error) }
    }

    public func decline(id: String, as account: StellarAddress) async throws(AskFailure) {
        do { _ = try await authorized(userInitiated: true) { [relay] token in try await relay.declineAsk(token: token, id: id) } } catch { throw Self.failure(for: error) }
    }

    static func failure(for error: any Error) -> AskFailure {
        if let failure = error as? AskFailure { return failure }
        guard let relay = error as? RelayError else { return AskFailure(message: Copy.text("error.ask.cancelled"), cancelled: true) }
        switch relay {
        case .transport: return AskFailure(message: Copy.text("error.offline"))
        case .server(_, "conflict", _, _): return AskFailure(message: Copy.text("error.ask.closed"))
        case .server(_, "not_found", _, _): return AskFailure(message: Copy.text("error.ask.closed"))
        case .server(_, "rate_limited", _, _): return AskFailure(message: Copy.text("error.ask.tooMany"))
        default: return AskFailure(message: Copy.text("error.ask.failed"))
        }
    }
}
