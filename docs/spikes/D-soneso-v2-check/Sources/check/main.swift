import CryptoKit
import Foundation
import stellarsdk

func sha256(_ d: Data) -> Data { Data(SHA256.hash(data: d)) }
func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }
var failures = 0
@MainActor func check(_ name: String, _ ok: Bool) {
    print(ok ? "PASS" : "FAIL", name)
    if !ok { failures += 1 }
}

let vectorsURL = URL(fileURLWithPath: CommandLine.arguments[1])
let v = try JSONSerialization.jsonObject(with: Data(contentsOf: vectorsURL)) as! [String: Any]
let net = (v["network"] as! [String: Any])["passphrase"] as! String
let recorded = (v["recordedAuthEntry"] as! [String: Any])["xdrRecordedBySimulation"] as! String
let expiry = UInt32(v["signatureExpirationLedger"] as! Int)
let steps = v["steps"] as! [String: String]
let inputs = v["inputs"] as! [String: Any]

// Q1: v2 credentials and the v2 host preimage
var entry = try SorobanAuthorizationEntryXDR(fromBase64: recorded)
guard case .addressV2(var creds) = entry.credentials else { fatalError("recorded entry is not addressV2") }
check("recorded entry decodes as SorobanCredentialsXDR.addressV2", true)
creds.signatureExpirationLedger = expiry
entry.credentials = .addressV2(creds)
let preimage = try entry.buildPreimage(network: Network.custom(passphrase: net))
if case .sorobanAuthorizationWithAddress = preimage { check("preimage case is .sorobanAuthorizationWithAddress", true) } else { check("preimage case is .sorobanAuthorizationWithAddress", false) }
let preimageBytes = Data(try XDREncoder.encode(preimage))
check("1 host preimage XDR equals vector", preimageBytes.base64EncodedString() == steps["1_hostSignaturePreimageXdr"])
let payload = sha256(preimageBytes)
check("2 host payload equals vector", hex(payload) == steps["2_hostSignaturePayload"])

// Q2: ScVal map / vec / u32 / bytes / address, and i128
let authPre: SCValXDR = .map([
    SCMapEntryXDR(key: .symbol("account"), val: .address(creds.address)),
    SCMapEntryXDR(key: .symbol("context_rule_ids"), val: .vec([.u32(0)])),
    SCMapEntryXDR(key: .symbol("signature_payload"), val: .bytes(payload)),
])
let authPreBytes = Data(try XDREncoder.encode(authPre))
check("3 AuthDigestPreimage XDR equals vector", authPreBytes.base64EncodedString() == steps["3_authDigestPreimageXdr"])
check("4 digest equals vector", hex(sha256(authPreBytes)) == steps["4_authDigest"])
let challenge = sha256(authPreBytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
check("5 challenge equals vector", challenge == steps["5_challenge"])

guard case .contractFn(let call) = entry.rootInvocation.function else { fatalError("not contractFn") }
check("root function name is transfer", call.functionNameString == "transfer")
let amountArg = call.args[2]
let built: SCValXDR = .i128(Int128PartsXDR(hi: 0, lo: 25_000_000))
check("i128 arg equals Int128PartsXDR(hi:0, lo:25000000)", Data(try XDREncoder.encode(amountArg)) == Data(try XDREncoder.encode(built)))
check("sub-invocations are readable (count = 0)", entry.rootInvocation.subInvocations.isEmpty)

// Soneso's own OZ helper, as an independent cross-check
let oz = try await OZSmartAccountAuth.computeEntryAuthDigest(entry: entry, expirationLedger: expiry, networkPassphrase: net, contextRuleIds: [0], scheme: .preimageV1)
check("OZSmartAccountAuth.computeEntryAuthDigest payload equals vector", hex(oz.signaturePayload) == steps["2_hostSignaturePayload"])
check("OZSmartAccountAuth.computeEntryAuthDigest digest equals vector", hex(oz.authDigest) == steps["4_authDigest"])

print(failures == 0 ? "ALL PASS" : "\(failures) FAILED")
exit(failures == 0 ? 0 : 1)
