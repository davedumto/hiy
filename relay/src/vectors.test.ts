/**
 * Recomputes every value in docs/vectors/auth-digest.json from its inputs.
 * If this passes, the file is internally consistent and a client that follows the same steps
 * (D-010, D-016, D-017) reproduces it byte for byte. The Swift test suite does the same later.
 */
import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Address, xdr } from "@stellar/stellar-sdk";
import {
  authDigest,
  authPayloadScVal,
  buildAuthenticatorData,
  buildClientDataJson,
  externalSignerScVal,
  hostSignaturePreimage,
  inspectEntry,
  isLowS,
  sha256,
  verifyRs,
  webAuthnKeyData,
  webAuthnSigDataScVal,
  webAuthnSignedMessage,
  withExpirationAndSignature,
} from "./smartAccount.js";

const VECTORS_PATH = fileURLToPath(new URL("../../docs/vectors/auth-digest.json", import.meta.url));

interface Vectors {
  network: { passphrase: string; networkIdSha256: string };
  inputs: {
    smartAccount: string;
    verifierContract: string;
    credentialId: string;
    publicKey65: string;
    keyData: string;
    transfer: { from: string; to: string; amountBaseUnits: string; function: string };
    contextRuleIds: number[];
    relyingParty: { rpId: string; origin: string };
    authenticator: { flags: number; signCount: number };
  };
  recordedAuthEntry: { xdrRecordedBySimulation: string; credentialsVersion: string; nonce: string };
  signatureExpirationLedger: number;
  steps: Record<string, string>;
  onChain: { transferTx: string };
}

const v = JSON.parse(readFileSync(VECTORS_PATH, "utf8")) as Vectors;
const hex = (s: string): Buffer => Buffer.from(s, "hex");
const b64 = (s: string): Buffer => Buffer.from(s, "base64");
const toB64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");

/** SPKI DER prefix for an uncompressed P-256 public key; the 65-byte point follows. */
const P256_SPKI_PREFIX = hex("3059301306072a8648ce3d020106082a8648ce3d030107034200");

const recorded = xdr.SorobanAuthorizationEntry.fromXDR(v.recordedAuthEntry.xdrRecordedBySimulation, "base64");
const info = inspectEntry(recorded);
const account = new Address(v.inputs.smartAccount);

describe("golden vectors: docs/vectors/auth-digest.json", () => {
  it("has the 12 steps in order and a transaction hash", () => {
    assert.deepEqual(
      Object.keys(v.steps).map((k) => Number(k.split("_")[0])),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    );
    assert.match(v.onChain.transferTx, /^[0-9a-f]{64}$/);
  });

  it("network id is sha256 of the passphrase", () => {
    assert.equal(sha256(Buffer.from(v.network.passphrase)).toString("hex"), v.network.networkIdSha256);
  });

  it("key_data is the 65-byte public key followed by the credential id", () => {
    const keyData = webAuthnKeyData(hex(v.inputs.publicKey65), hex(v.inputs.credentialId));
    assert.equal(keyData.toString("hex"), v.inputs.keyData);
  });

  it("the recorded entry is for the smart account and carries the recorded nonce and version", () => {
    assert.equal(info.address.toString(), v.inputs.smartAccount);
    assert.equal(info.nonce.toString(), v.recordedAuthEntry.nonce);
    assert.equal(info.version, v.recordedAuthEntry.credentialsVersion);
  });

  const hostInput = {
    networkPassphrase: v.network.passphrase,
    credentials: info.version,
    nonce: info.nonce,
    signatureExpirationLedger: v.signatureExpirationLedger,
    address: account,
    invocation: recorded.rootInvocation,
  };

  it("steps 1-2: host signature preimage and payload", () => {
    const preimage = hostSignaturePreimage(hostInput);
    assert.equal(toB64(preimage.toXDR()), v.steps["1_hostSignaturePreimageXdr"]);
    assert.equal(sha256(preimage.toXDR()).toString("hex"), v.steps["2_hostSignaturePayload"]);
  });

  it("steps 3-5: AuthDigestPreimage, digest, challenge", () => {
    const d = authDigest(account, hex(v.steps["2_hostSignaturePayload"]!), v.inputs.contextRuleIds);
    assert.equal(d.preimageXdr.toString("base64"), v.steps["3_authDigestPreimageXdr"]);
    assert.equal(d.digest.toString("hex"), v.steps["4_authDigest"]);
    assert.equal(d.challenge, v.steps["5_challenge"]);
    assert.equal(d.challenge.length, 43);
  });

  it("steps 6-8: authenticatorData, clientDataJSON, signed message", () => {
    const authData = buildAuthenticatorData(v.inputs.relyingParty.rpId, v.inputs.authenticator.flags, v.inputs.authenticator.signCount);
    const clientData = buildClientDataJson(v.steps["5_challenge"]!, v.inputs.relyingParty.origin);
    assert.equal(authData.toString("hex"), v.steps["6_authenticatorData"]);
    assert.equal(clientData, v.steps["7_clientDataJSON"]);
    assert.equal(webAuthnSignedMessage(authData, clientData).toString("hex"), v.steps["8_signedMessage"]);
  });

  it("step 9: the signature is low-S and verifies under the public key over the signed message", () => {
    const rs = hex(v.steps["9_rawSignatureRS"]!);
    assert.equal(rs.length, 64);
    assert.equal(isLowS(rs), true);
    const publicKey = createPublicKey({ key: Buffer.concat([P256_SPKI_PREFIX, hex(v.inputs.publicKey65)]), format: "der", type: "spki" });
    assert.equal(verifyRs(publicKey, hex(v.steps["8_signedMessage"]!), rs), true);
  });

  it("steps 10-12: WebAuthnSigData, AuthPayload and the signed entry", () => {
    const sigData = webAuthnSigDataScVal({
      signature: hex(v.steps["9_rawSignatureRS"]!),
      authenticatorData: hex(v.steps["6_authenticatorData"]!),
      clientDataJson: v.steps["7_clientDataJSON"]!,
    });
    assert.equal(toB64(sigData.toXDR()), v.steps["10_webAuthnSigDataXdr"]);

    const signer = externalSignerScVal(v.inputs.verifierContract, hex(v.inputs.keyData));
    const payload = authPayloadScVal([{ signer, sigData }], v.inputs.contextRuleIds);
    assert.equal(toB64(payload.toXDR()), v.steps["11_authPayloadXdr"]);

    const signedEntry = withExpirationAndSignature(recorded, v.signatureExpirationLedger, payload);
    assert.equal(toB64(signedEntry.toXDR()), v.steps["12_signedAuthEntryXdr"]);
  });

  it("the transfer in the recorded entry is the one the inputs describe", () => {
    const fn = recorded.rootInvocation.function;
    assert.equal(fn.type, "sorobanAuthorizedFunctionTypeContractFn");
    if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") return;
    const args = fn.contractFn.args;
    assert.equal(String(fn.contractFn.functionName), v.inputs.transfer.function);
    assert.equal(Address.fromScVal(args[0]!).toString(), v.inputs.transfer.from);
    assert.equal(Address.fromScVal(args[1]!).toString(), v.inputs.transfer.to);
    assert.equal(recorded.rootInvocation.subInvocations.length, 0);
  });
});
