import Foundation
import HiyCore
import HiyPasskey
import HiyStellar

/// A tag found in the directory and the wallet behind it.
public struct TagMatch: Equatable, Sendable {
    public let tag: String
    public let address: StellarAddress
    public init(tag: String, address: StellarAddress) {
        self.tag = tag
        self.address = address
    }
}

/// Why a tag could not be reserved, in words a person can act on.
public enum DirectoryFailure: Error, Equatable, Sendable {
    case invalid
    case taken(String)
    case reserved
    case alreadyHasTag
    case changeLater
    case tooMany
    case offline
    case cancelled
    case other

    public var message: String {
        switch self {
        case .invalid: return Copy.text("onboarding.tag.invalid")
        case .taken(let tag): return Copy.text("onboarding.tag.taken", ["tag": tag, "suggestion": Self.suggestion(for: tag)])
        case .reserved: return Copy.text("onboarding.tag.reserved")
        case .alreadyHasTag, .other: return Copy.text("onboarding.tag.error")
        case .changeLater: return Copy.text("settings.tag.changeLater")
        case .tooMany: return Copy.text("onboarding.tag.limit")
        case .offline: return Copy.text("error.offline")
        case .cancelled: return Copy.text("onboarding.tag.cancelled")
        }
    }

    /// A free-looking neighbour of a taken tag: the same tag with a short number. The person can change it.
    static func suggestion(for tag: String) -> String {
        let base = String(tag.prefix(TagRules.maximumLength - 2))
        return base + String(Int.random(in: 10...99))
    }
}

/// The directory of tags and the testnet faucet, as the Mac uses them. The screens use this and never the relay.
public protocol DirectoryService: Sendable {
    /// The wallet that has exactly this tag, or `nil`.
    func lookup(tag: String) async throws -> TagMatch?
    /// This wallet's own tag, or `nil`.
    func ownTag() async throws -> String?
    /// The tag of any wallet, or `nil` when it has none. Used to name the sender of a hiy this Mac has no name for.
    func tag(of account: StellarAddress) async throws -> String?
    /// Tells the relay this wallet exists (it is already on chain; nothing is sent and nothing asks for Touch ID).
    /// Safe to repeat. A relay that never saw the wallet, a new host for example, cannot find or pay it until then.
    func register() async throws
    /// Reserves a tag for this wallet. Asks for Touch ID.
    func reserve(tag: String) async throws(DirectoryFailure) -> String
    /// Changes this wallet's tag. Asks for Touch ID.
    func change(tag: String) async throws(DirectoryFailure) -> String
    /// Test money for a new wallet (testnet only). Returns the amount sent.
    func requestTestMoney() async throws -> USDCAmount
}

extension DirectoryService {
    public func tag(of account: StellarAddress) async throws -> String? { nil }
}

/// What the app uses when there is no network service behind the directory (tests, previews).
public struct NoDirectory: DirectoryService {
    public init() {}
    public func lookup(tag: String) async throws -> TagMatch? { nil }
    public func ownTag() async throws -> String? { nil }
    public func register() async throws {}
    public func reserve(tag: String) async throws(DirectoryFailure) -> String { throw .other }
    public func change(tag: String) async throws(DirectoryFailure) -> String { throw .other }
    public func requestTestMoney() async throws -> USDCAmount { throw DirectoryFailure.other }
}

/// The real directory: the relay, with the wallet's own passkey signing the requests that change anything.
public struct RelayDirectory: DirectoryService {
    private let relay: RelayClient
    private let address: StellarAddress
    private let identity: (credentialID: Data, publicKey65: Data)?
    private let makeSigner: @Sendable () async throws -> RequestSigner

    public init(
        relay: RelayClient, address: StellarAddress, identity: (credentialID: Data, publicKey65: Data)? = nil,
        makeSigner: @escaping @Sendable () async throws -> RequestSigner
    ) {
        self.relay = relay
        self.address = address
        self.identity = identity
        self.makeSigner = makeSigner
    }

    public func register() async throws {
        guard let identity else { return }
        // Idempotent on the relay: a wallet already on chain is recorded without a transaction (the same call a send makes).
        _ = try await relay.deployAccount(credentialID: identity.credentialID, publicKey65: identity.publicKey65, idempotencyKey: "deploy-\(identity.credentialID.hexString)")
    }

    public func lookup(tag: String) async throws -> TagMatch? {
        try await relay.lookupTag(tag).map { TagMatch(tag: $0.tag, address: $0.address) }
    }

    public func ownTag() async throws -> String? { try await relay.tag(of: address) }

    public func tag(of account: StellarAddress) async throws -> String? { try await relay.tag(of: account) }

    public func reserve(tag: String) async throws(DirectoryFailure) -> String {
        guard let name = TagRules.normalized(tag) else { throw .invalid }
        do {
            let signed = try await makeSigner().sign(.tagReserve, subject: name)
            return try await relay.reserveTag(name, signed: signed).tag
        } catch {
            throw Self.failure(for: error, tag: name)
        }
    }

    public func change(tag: String) async throws(DirectoryFailure) -> String {
        guard let name = TagRules.normalized(tag) else { throw .invalid }
        do {
            let signed = try await makeSigner().sign(.tagChange, subject: name)
            return try await relay.changeTag(name, signed: signed).tag
        } catch {
            throw Self.failure(for: error, tag: name)
        }
    }

    public func requestTestMoney() async throws -> USDCAmount { try await relay.requestFaucet(account: address).amount }

    static func failure(for error: any Error, tag: String) -> DirectoryFailure {
        guard let relay = error as? RelayError else { return .cancelled }
        switch relay {
        case .transport: return .offline
        case .server(let status, _, let message, _):
            switch status {
            case 400: return .invalid
            case 403: return message.contains("reserved") ? .reserved : .other
            case 409:
                if message.contains("taken") || message.contains("given up") { return .taken(tag) }
                if message.contains("already has a tag") { return .alreadyHasTag }
                if message.contains("30 days") { return .changeLater }
                return .other
            case 429: return .tooMany
            default: return .other
            }
        default: return .other
        }
    }
}
