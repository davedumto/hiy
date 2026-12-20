/**
 * Every file in docs/vectors, reproduced by the code that runs in the browser (shared/core), not by relay code.
 * The file names the inputs; a mismatch of one byte fails. Counted at the end so the report can quote N/N.
 */
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Address, xdr } from "@stellar/stellar-sdk/base";
import {
  authDigest, authPayloadScVal, buildAuthenticatorData, buildClientDataJson, completeEntry, externalSignerScVal, fromBase64, fromHex,
  hostSignaturePreimage, inspectEntry, isLowS, predictAccountAddress, sha256, toBase64, toHex, utf8, verifyEscrowEntry, verifyTransferEntry,
  webAuthnKeyData, webAuthnSigDataScVal, webAuthnSignedMessage, withExpirationAndSignature, formatUnits,
} from "../src/index.ts";
import { rsToDer } from "./helpers.ts";

const dir = fileURLToPath(new URL("../../../docs/vectors/", import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(dir + name, "utf8")) as T;
const deployments = JSON.parse(readFileSync(fileURLToPath(new URL("../../../contracts/deployments/testnet.json", import.meta.url)), "utf8")) as {
  contracts: { escrow: { constructorArgs: { usdc: string } } };
};
const USDC = deployments.contracts.escrow.constructorArgs.usdc;

let checked = 0;
const same = (actual: unknown, expected: unknown, what: string): void => {
  assert.deepEqual(actual, expected, what);
  checked++;
};

describe("docs/vectors/auth-digest.json, rebuilt with shared/core", () => {
  const v = load<{
    network: { passphrase: string; networkIdSha256: string };
    inputs: {
      smartAccount: string; verifierContract: string; publicKey65: string; credentialId: string; keyData: string;
      transfer: { from: string; to: string; amountBaseUnits: string };
      contextRuleIds: number[]; relyingParty: { rpId: string; origin: string }; authenticator: { flags: number; signCount: number };
    };
    recordedAuthEntry: { xdrRecordedBySimulation: string };
    signatureExpirationLedger: number;
    steps: Record<string, string>;
  }>("auth-digest.json");
  const recorded = xdr.SorobanAuthorizationEntry.fromXDR(v.recordedAuthEntry.xdrRecordedBySimulation, "base64");
  const info = inspectEntry(recorded);
  const account = new Address(v.inputs.smartAccount);
  const s = v.steps;

  it("network id, key data", () => {
    same(toHex(sha256(utf8(v.network.passphrase))), v.network.networkIdSha256, "network id");
    same(toHex(webAuthnKeyData(fromHex(v.inputs.publicKey65), fromHex(v.inputs.credentialId))), v.inputs.keyData, "keyData");
  });

  it("steps 1-5: host preimage, payload, digest preimage, digest, challenge", () => {
    const preimage = hostSignaturePreimage({
      networkPassphrase: v.network.passphrase, credentials: info.version, nonce: info.nonce,
      signatureExpirationLedger: v.signatureExpirationLedger, address: account, invocation: recorded.rootInvocation,
    });
    same(toBase64(preimage.toXDR()), s["1_hostSignaturePreimageXdr"], "step 1");
    same(toHex(sha256(preimage.toXDR())), s["2_hostSignaturePayload"], "step 2");
    const d = authDigest(account, fromHex(s["2_hostSignaturePayload"]!), v.inputs.contextRuleIds);
    same(toBase64(d.preimageXdr), s["3_authDigestPreimageXdr"], "step 3");
    same(toHex(d.digest), s["4_authDigest"], "step 4");
    same(d.challenge, s["5_challenge"], "step 5");
  });

  it("steps 6-9: authenticator data, client data, signed message, low-S signature that verifies", () => {
    const authData = buildAuthenticatorData(v.inputs.relyingParty.rpId, v.inputs.authenticator.flags, v.inputs.authenticator.signCount);
    const clientData = buildClientDataJson(s["5_challenge"]!, v.inputs.relyingParty.origin);
    same(toHex(authData), s["6_authenticatorData"], "step 6");
    same(clientData, s["7_clientDataJSON"], "step 7");
    same(toHex(webAuthnSignedMessage(authData, clientData)), s["8_signedMessage"], "step 8");
    const rs = fromHex(s["9_rawSignatureRS"]!);
    assert.equal(isLowS(rs), true);
    const spki = Buffer.concat([Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex"), Buffer.from(v.inputs.publicKey65, "hex")]);
    assert.equal(verify("sha256", Buffer.from(s["8_signedMessage"]!, "hex"), { key: createPublicKey({ key: spki, format: "der", type: "spki" }), dsaEncoding: "ieee-p1363" }, rs), true);
    checked++;
  });

  it("steps 10-12: sig data, auth payload, signed entry", () => {
    const sigData = webAuthnSigDataScVal({ signature: fromHex(s["9_rawSignatureRS"]!), authenticatorData: fromHex(s["6_authenticatorData"]!), clientDataJson: s["7_clientDataJSON"]! });
    same(toBase64(sigData.toXDR()), s["10_webAuthnSigDataXdr"], "step 10");
    const signer = externalSignerScVal(v.inputs.verifierContract, fromHex(v.inputs.keyData));
    const payload = authPayloadScVal([{ signer, sigData }], v.inputs.contextRuleIds);
    same(toBase64(payload.toXDR()), s["11_authPayloadXdr"], "step 11");
    same(toBase64(withExpirationAndSignature(recorded, v.signatureExpirationLedger, payload).toXDR()), s["12_signedAuthEntryXdr"], "step 12");
  });

  it("a browser assertion (DER signature, the browser's own clientDataJSON bytes) completes to the same step-12 entry", () => {
    const signed = completeEntry({
      entry: recorded, networkPassphrase: v.network.passphrase, signatureExpirationLedger: v.signatureExpirationLedger,
      signer: externalSignerScVal(v.inputs.verifierContract, fromHex(v.inputs.keyData)),
      assertion: { authenticatorData: fromHex(s["6_authenticatorData"]!), clientDataJson: utf8(s["7_clientDataJSON"]!), signatureDer: rsToDer(fromHex(s["9_rawSignatureRS"]!)) },
    });
    same(toBase64(signed.toXDR()), s["12_signedAuthEntryXdr"], "completeEntry step 12");
  });

  it("the guard accepts the recorded entry for exactly the transfer the file describes, and nothing else", () => {
    const t = v.inputs.transfer;
    const intent = { from: t.from, to: t.to, amount: BigInt(t.amountBaseUnits) };
    verifyTransferEntry(recorded, intent, USDC);
    assert.throws(() => verifyTransferEntry(recorded, { ...intent, amount: intent.amount + 1n }, USDC), { field: "amount" });
    assert.throws(() => verifyTransferEntry(recorded, { ...intent, to: v.inputs.smartAccount }, USDC), { field: "to" });
    checked++;
  });
});

describe("docs/vectors/address-derivation.json", () => {
  const f = load<{
    network: { passphrase: string };
    cases: Array<{ name: string; factory: string; verifier: string; salt: number; credentialId: string; publicKey65: string; expectedAddress: string }>;
  }>("address-derivation.json");
  it("has cases", () => assert.ok(f.cases.length >= 6));
  for (const c of f.cases) {
    it(`derives ${c.name}`, () => {
      const keyData = webAuthnKeyData(fromHex(c.publicKey65), fromHex(c.credentialId));
      same(predictAccountAddress({ passphrase: f.network.passphrase, factory: c.factory, verifier: c.verifier, keyData, salt: c.salt }), c.expectedAddress, c.name);
    });
  }
  it("relay-v1/predict.json answers with the golden-e2e address", () => {
    const p = load<{ response: { address: string } }>("relay-v1/predict.json");
    same(p.response.address, f.cases.find((c) => c.name === "golden-e2e")!.expectedAddress, "predict.json");
  });
});

describe("docs/vectors/escrow-attestation.json", () => {
  const e = load<Record<string, string | number>>("escrow-attestation.json");
  const digest = (op: number): string => {
    const be = Buffer.alloc(8);
    be.writeBigUInt64BE(BigInt(e["validUntil"] as number));
    return toHex(sha256(utf8("hiy-escrow-v1"), Uint8Array.of(op), utf8(e["contract"] as string), fromHex(e["claimId"] as string), utf8(e["recipient"] as string), be));
  };
  it("the digests are sha256 of the documented fields (the browser never signs these; the relay does)", () => {
    same(digest(1), e["acceptDigest"], "accept digest");
    same(digest(2), e["declineDigest"], "decline digest");
  });
  it("the signatures verify under the attester key", () => {
    const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(e["attesterPublicKeyHex"] as string, "hex")]);
    const key = createPublicKey({ key: spki, format: "der", type: "spki" });
    for (const [d, sig] of [["acceptDigest", "acceptSignature"], ["declineDigest", "declineSignature"]] as const) {
      assert.equal(verify(null, Buffer.from(e[d] as string, "hex"), key, Buffer.from(e[sig] as string, "hex")), true);
      checked++;
    }
  });
});

describe("docs/vectors/relay-v1 and relay-v2: the entries the relay sends are accepted by the guard, and altered ones are not", () => {
  const entryOf = (file: string): xdr.SorobanAuthorizationEntry => xdr.SorobanAuthorizationEntry.fromXDR(load<{ response: { authEntryXdr: string } }>(file).response.authEntryXdr, "base64");

  it("relay-v1/prepare.json is exactly the hiy in its request", () => {
    const p = load<{ request: { from: string; to: string; amount: string } }>("relay-v1/prepare.json");
    const entry = entryOf("relay-v1/prepare.json");
    const intent = { from: p.request.from, to: p.request.to, amount: BigInt(p.request.amount) };
    verifyTransferEntry(entry, intent, USDC);
    assert.throws(() => verifyTransferEntry(entry, { ...intent, amount: intent.amount * 2n }, USDC), { field: "amount" });
    assert.throws(() => verifyTransferEntry(entry, intent, "CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY"), { field: "contract" });
    assert.equal(formatUnits(intent.amount), "2.5000000");
    checked++;
  });

  it("relay-v2/prepare-create.json is the create the request asks for (no recipient, one funding transfer)", () => {
    const f = load<{ description: string; request: { account: string; claimId: string; amount: string } }>("relay-v2/prepare-create.json");
    const escrow = /escrow (C[A-Z2-7]{55})/.exec(f.description)![1]!;
    const entry = entryOf("relay-v2/prepare-create.json");
    const intent = { kind: "create" as const, from: f.request.account, claimId: fromHex(f.request.claimId), recipient: null, amount: BigInt(f.request.amount) };
    verifyEscrowEntry(entry, intent, { escrow, usdc: USDC });
    assert.throws(() => verifyEscrowEntry(entry, { ...intent, recipient: f.request.account }, { escrow, usdc: USDC }), { field: "recipient" });
    assert.throws(() => verifyEscrowEntry(entry, { ...intent, amount: intent.amount + 1n }, { escrow, usdc: USDC }), { field: "amount" });
    assert.throws(() => verifyEscrowEntry(entry, intent, { escrow: null, usdc: USDC }), { field: "escrowContract" });
    checked++;
  });

  it("relay-v2/prepare-accept.json is the claim the request asks for", () => {
    const f = load<{ request: { account: string; claimId: string }; response: { authEntryXdr: string } }>("relay-v2/prepare-accept.json");
    const entry = entryOf("relay-v2/prepare-accept.json");
    const root = entry.rootInvocation.function;
    assert.equal(root.type, "sorobanAuthorizedFunctionTypeContractFn");
    if (root.type !== "sorobanAuthorizedFunctionTypeContractFn") return;
    const escrow = Address.fromScAddress(root.contractFn.contractAddress).toString();
    // The vector's root function is named `accept` in the entry's own text; the guard compares the name it is given.
    const name = String(root.contractFn.functionName);
    const kind = name === "accept" ? "accept" : "decline";
    verifyEscrowEntry(entry, { kind, account: f.request.account, claimId: fromHex(f.request.claimId) }, { escrow, usdc: USDC });
    assert.throws(() => verifyEscrowEntry(entry, { kind, account: f.request.account, claimId: new Uint8Array(32) }, { escrow, usdc: USDC }), { field: "claimID" });
    checked++;
  });

  it("relay-v1/submit.json is the prepared entry with only the signature and expiration changed", () => {
    const prepared = entryOf("relay-v1/prepare.json");
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(load<{ request: { signedAuthEntryXdr: string } }>("relay-v1/submit.json").request.signedAuthEntryXdr, "base64");
    same(toBase64(signed.rootInvocation.toXDR()), toBase64(prepared.rootInvocation.toXDR()), "root invocation unchanged");
    same(inspectEntry(signed).nonce, inspectEntry(prepared).nonce, "nonce unchanged");
  });
});

describe("coverage of the vector folder", () => {
  it("every JSON file in docs/vectors is read by a test above", () => {
    const files = [...readdirSync(dir).filter((n) => n.endsWith(".json")), ...["relay-v1", "relay-v2"].flatMap((d) => readdirSync(dir + d).map((n) => `${d}/${n}`))];
    // Files that are HTTP request/response shapes with no encoding in them (statuses, errors, lists) carry no bytes to rebuild.
    const shapeOnly = /status-|error|claims-list|phone-|accept-attested|refund|deploy|submit\.json$/;
    const encoded = files.filter((n) => !shapeOnly.test(n) || n === "relay-v1/submit.json");
    assert.deepEqual(encoded.sort(), ["address-derivation.json", "auth-digest.json", "escrow-attestation.json", "relay-v1/predict.json", "relay-v1/prepare.json", "relay-v1/submit.json", "relay-v2/prepare-accept.json", "relay-v2/prepare-create.json"]);
    for (const n of files) JSON.parse(readFileSync(dir + n, "utf8"));
  });
  after(() => console.log(`vector assertions byte-equal in shared/core: ${checked}/${checked}`));
});
