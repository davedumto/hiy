import Foundation
import HiyCore
import XCTest
import stellarsdk
@testable import HiyStellar

/// A small, fixed PRNG (SplitMix64), so a failing case can be replayed from its seed on any machine.
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64
    init(seed: UInt64) { state = seed }

    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// One random authorization entry plus the other inputs of the digest.
struct DigestCase {
    let entry: SorobanAuthorizationEntryXDR
    let expirationLedger: UInt32
    let networkPassphrase: String
    let contextRuleIDs: [UInt32]
    /// How many nested invocations the case has below the root; used to check the generator is not trivial.
    let depth: Int
}

enum DigestCases {
    static func generate(_ g: inout SeededGenerator) throws -> DigestCase {
        let accountKind: StellarAddress.Kind = Bool.random(using: &g) ? .account : .contract
        let account = try StellarAddress(kind: accountKind, payload: randomData(32, &g))

        let (invocation, depth) = try randomInvocation(maxDepth: 2, &g)
        let credentials = SorobanAddressCredentialsXDR(
            address: try account.scAddress(),
            nonce: Int64(bitPattern: g.next()),
            signatureExpirationLedger: UInt32.random(in: 0 ... UInt32.max, using: &g),
            signature: .void)
        let entry = SorobanAuthorizationEntryXDR(credentials: .addressV2(credentials), rootInvocation: invocation)

        let passphrases = [
            "Test SDF Network ; September 2015",
            "Public Global Stellar Network ; September 2015",
            "Standalone Network ; February 2017",
            "net-\(UInt32.random(in: 0 ... UInt32.max, using: &g))",
        ]
        let ruleCount = Int.random(in: 1 ... 4, using: &g)
        return DigestCase(
            entry: entry,
            expirationLedger: UInt32.random(in: 0 ... UInt32.max, using: &g),
            networkPassphrase: passphrases.randomElement(using: &g)!,
            contextRuleIDs: (0 ..< ruleCount).map { _ in UInt32.random(in: 0 ... UInt32.max, using: &g) },
            depth: depth)
    }

    private static func randomData(_ count: Int, _ g: inout SeededGenerator) -> Data {
        Data((0 ..< count).map { _ in UInt8.random(in: 0 ... 255, using: &g) })
    }

    private static func randomName(_ g: inout SeededGenerator) -> String {
        let alphabet = Array("abcdefghijklmnopqrstuvwxyz_0123456789")
        let length = Int.random(in: 1 ... 32, using: &g)
        return String((0 ..< length).map { _ in alphabet.randomElement(using: &g)! })
    }

    private static func randomAddress(_ g: inout SeededGenerator) throws -> SCAddressXDR {
        let kind: StellarAddress.Kind = Bool.random(using: &g) ? .account : .contract
        return try StellarAddress(kind: kind, payload: randomData(32, &g)).scAddress()
    }

    private static func randomValue(depth: Int, _ g: inout SeededGenerator) throws -> SCValXDR {
        let choices = depth > 0 ? 13 : 11
        switch Int.random(in: 0 ..< choices, using: &g) {
        case 0: return .bool(Bool.random(using: &g))
        case 1: return .void
        case 2: return .u32(UInt32.random(in: 0 ... UInt32.max, using: &g))
        case 3: return .i32(Int32.random(in: Int32.min ... Int32.max, using: &g))
        case 4: return .u64(g.next())
        case 5: return .i64(Int64(bitPattern: g.next()))
        case 6: return .i128(Int128PartsXDR(hi: Int64(bitPattern: g.next()), lo: g.next()))
        case 7: return .u128(UInt128PartsXDR(hi: g.next(), lo: g.next()))
        case 8: return .symbol(randomName(&g))
        case 9: return .bytes(randomData(Int.random(in: 0 ... 80, using: &g), &g))
        case 10: return .address(try randomAddress(&g))
        case 11:
            let count = Int.random(in: 0 ... 3, using: &g)
            return .vec(try (0 ..< count).map { _ in try randomValue(depth: depth - 1, &g) })
        default:
            // A map as the host requires it: symbol keys in byte order, no duplicates.
            let keys = Set((0 ..< Int.random(in: 0 ... 3, using: &g)).map { _ in randomName(&g) }).sorted { Array($0.utf8).lexicographicallyPrecedes(Array($1.utf8)) }
            return .map(try keys.map { SCMapEntryXDR(key: .symbol($0), val: try randomValue(depth: depth - 1, &g)) })
        }
    }

    private static func randomInvocation(maxDepth: Int, _ g: inout SeededGenerator) throws -> (SorobanAuthorizedInvocationXDR, Int) {
        let args = try (0 ..< Int.random(in: 0 ... 5, using: &g)).map { _ in try randomValue(depth: 2, &g) }
        let call = InvokeContractArgsXDR(
            contractAddress: try StellarAddress(kind: .contract, payload: randomData(32, &g)).scAddress(),
            functionName: randomName(&g), args: args)
        var children: [SorobanAuthorizedInvocationXDR] = []
        var deepest = 0
        if maxDepth > 0 {
            for _ in 0 ..< Int.random(in: 0 ... 2, using: &g) {
                let (child, childDepth) = try randomInvocation(maxDepth: maxDepth - 1, &g)
                children.append(child)
                deepest = max(deepest, childDepth + 1)
            }
        }
        return (SorobanAuthorizedInvocationXDR(function: .contractFn(call), subInvocations: children), deepest)
    }
}

/// Our digest against Soneso's OpenZeppelin smart-account module, an independent implementation of the
/// same scheme, for 200 random inputs (D-026). The seed is fixed so a failure reproduces; set
/// `HIY_DIFF_SEED=<number>` to try another one.
final class SonesoDifferentialTests: XCTestCase {
    static let caseCount = 200
    static let defaultSeed: UInt64 = 0x2026_1219

    private var seed: UInt64 {
        ProcessInfo.processInfo.environment["HIY_DIFF_SEED"].flatMap { UInt64($0) } ?? Self.defaultSeed
    }

    func testOurDigestEqualsSonesosForRandomInputs() async throws {
        var generator = SeededGenerator(seed: seed)
        var digests = Set<Data>()
        var withSubInvocations = 0
        var accounts = Set<StellarAddress.Kind>()
        var failures = 0

        for index in 0 ..< Self.caseCount {
            let c = try DigestCases.generate(&generator)
            let context = "seed \(seed), case \(index) (rerun with HIY_DIFF_SEED=\(seed))"

            let ours = try AuthDigest(
                entry: c.entry, signatureExpirationLedger: c.expirationLedger,
                networkPassphrase: c.networkPassphrase, contextRuleIDs: c.contextRuleIDs)
            let theirs = try await OZSmartAccountAuth.computeEntryAuthDigest(
                entry: c.entry, expirationLedger: c.expirationLedger, networkPassphrase: c.networkPassphrase,
                contextRuleIds: c.contextRuleIDs, scheme: .preimageV1)

            if theirs.signaturePayload != ours.hostPayload || theirs.authDigest != ours.digest {
                failures += 1
                XCTFail("""
                    digest differs for \(context)
                    host payload ours   \(ours.hostPayload.hexString)
                    host payload theirs \(theirs.signaturePayload.hexString)
                    digest ours         \(ours.digest.hexString)
                    digest theirs       \(theirs.authDigest.hexString)
                    network \(c.networkPassphrase), expiration \(c.expirationLedger), rules \(c.contextRuleIDs)
                    """)
            }
            digests.insert(ours.digest)
            if c.depth > 0 { withSubInvocations += 1 }
            if case .addressV2(let credentials) = c.entry.credentials, let kind = try? StellarAddress(scAddress: credentials.address).kind {
                accounts.insert(kind)
            }
        }

        XCTAssertEqual(failures, 0, "seed \(seed)")
        // The generator must actually vary, or 200 equal results prove little.
        XCTAssertEqual(digests.count, Self.caseCount, "every random case gives a different digest (seed \(seed))")
        XCTAssertGreaterThan(withSubInvocations, 40, "some cases have sub-invocations (seed \(seed))")
        XCTAssertEqual(accounts, [.account, .contract], "both G and C accounts occur (seed \(seed))")
    }

    func testTheGeneratorIsReproducibleFromItsSeed() throws {
        var a = SeededGenerator(seed: 42)
        var b = SeededGenerator(seed: 42)
        var c = SeededGenerator(seed: 43)
        let first = try DigestCases.generate(&a)
        let again = try DigestCases.generate(&b)
        let other = try DigestCases.generate(&c)
        XCTAssertEqual(try first.entry.xdrEncoded(), try again.entry.xdrEncoded())
        XCTAssertNotEqual(try first.entry.xdrEncoded(), try other.entry.xdrEncoded())
        XCTAssertEqual(first.contextRuleIDs, again.contextRuleIDs)
    }

    /// A deliberately wrong digest must be reported, so the comparison above cannot pass vacuously.
    func testTheComparisonDetectsADifference() async throws {
        var generator = SeededGenerator(seed: Self.defaultSeed)
        let c = try DigestCases.generate(&generator)
        let ours = try AuthDigest(entry: c.entry, signatureExpirationLedger: c.expirationLedger, networkPassphrase: c.networkPassphrase, contextRuleIDs: c.contextRuleIDs)
        let theirs = try await OZSmartAccountAuth.computeEntryAuthDigest(
            entry: c.entry, expirationLedger: c.expirationLedger &+ 1, networkPassphrase: c.networkPassphrase,
            contextRuleIds: c.contextRuleIDs, scheme: .preimageV1)
        XCTAssertNotEqual(theirs.authDigest, ours.digest, "an off-by-one expiration changes the digest")
        let otherRules = try await OZSmartAccountAuth.computeEntryAuthDigest(
            entry: c.entry, expirationLedger: c.expirationLedger, networkPassphrase: c.networkPassphrase,
            contextRuleIds: c.contextRuleIDs + [7], scheme: .preimageV1)
        XCTAssertNotEqual(otherRules.authDigest, ours.digest, "a different rule set changes the digest")
    }
}

extension SorobanAuthorizationEntryXDR {
    fileprivate func xdrEncoded() throws -> Data { try xdrBytes(self) }
}
