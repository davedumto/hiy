/**
 * Re-runs the shared vectors with the code that ships to the browser, in whatever runs it: the page `/selfcheck` in Chrome,
 * and Node in the tests. The vector files are passed in, and `subtle` is the WebCrypto the page really uses, so a browser that
 * handles bytes or P-256 differently shows up as a failed line here, not as a wrong signature on a person's money.
 */
import {
  Address, xdr, authDigest, authPayloadScVal, buildAuthenticatorData, buildClientDataJson, completeEntry, externalSignerScVal, fromHex,
  hostSignaturePreimage, inspectEntry, isLowS, normalizeLowS, predictAccountAddress, sha256, toBase64, toHex, utf8, verifyTransferEntry,
  webAuthnKeyData, webAuthnSigDataScVal, webAuthnSignedMessage, withExpirationAndSignature,
} from "../../../../shared/core/src/index.ts";

export interface AddressVectors {
  network: { passphrase: string };
  cases: Array<{ name: string; factory: string; verifier: string; salt: number; credentialId: string; publicKey65: string; expectedAddress: string }>;
}

export interface AuthDigestVectors {
  network: { passphrase: string };
  inputs: {
    smartAccount: string; verifierContract: string; publicKey65: string; credentialId: string; keyData: string;
    transfer: { from: string; to: string; amountBaseUnits: string };
    contextRuleIds: number[]; relyingParty: { rpId: string; origin: string }; authenticator: { flags: number; signCount: number };
  };
  recordedAuthEntry: { xdrRecordedBySimulation: string };
  signatureExpirationLedger: number;
  steps: Record<string, string>;
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface SelfCheckReport {
  passed: number;
  total: number;
  checks: Check[];
}

export interface SelfCheckInput {
  address: AddressVectors;
  digest: AuthDigestVectors;
  /** The canonical USDC contract the guard is told to expect. */
  usdc: string;
  subtle: SubtleCrypto;
}

export async function runSelfCheck(input: SelfCheckInput): Promise<SelfCheckReport> {
  const checks: Check[] = [];
  const check = async (name: string, body: () => boolean | Promise<boolean>): Promise<void> => {
    try {
      checks.push({ name, ok: (await body()) === true });
    } catch (e) {
      checks.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) });
    }
  };

  for (const c of input.address.cases) {
    await check(`address: ${c.name}`, () =>
      predictAccountAddress({ passphrase: input.address.network.passphrase, factory: c.factory, verifier: c.verifier, salt: c.salt, keyData: webAuthnKeyData(fromHex(c.publicKey65), fromHex(c.credentialId)) }) === c.expectedAddress);
  }

  const v = input.digest;
  const s = v.steps;
  const recorded = xdr.SorobanAuthorizationEntry.fromXDR(v.recordedAuthEntry.xdrRecordedBySimulation, "base64");
  const info = inspectEntry(recorded);
  const account = new Address(v.inputs.smartAccount);
  const preimage = hostSignaturePreimage({ networkPassphrase: v.network.passphrase, credentials: info.version, nonce: info.nonce, signatureExpirationLedger: v.signatureExpirationLedger, address: account, invocation: recorded.rootInvocation });
  const digest = authDigest(account, fromHex(s["2_hostSignaturePayload"]!), v.inputs.contextRuleIds);
  const authData = buildAuthenticatorData(v.inputs.relyingParty.rpId, v.inputs.authenticator.flags, v.inputs.authenticator.signCount);
  const clientData = buildClientDataJson(s["5_challenge"]!, v.inputs.relyingParty.origin);
  const signer = externalSignerScVal(v.inputs.verifierContract, fromHex(v.inputs.keyData));

  await check("digest: key data", () => toHex(webAuthnKeyData(fromHex(v.inputs.publicKey65), fromHex(v.inputs.credentialId))) === v.inputs.keyData);
  await check("digest: step 1 host preimage", () => toBase64(preimage.toXDR()) === s["1_hostSignaturePreimageXdr"]);
  await check("digest: step 2 payload", () => toHex(sha256(preimage.toXDR())) === s["2_hostSignaturePayload"]);
  await check("digest: step 3 preimage", () => toBase64(digest.preimageXdr) === s["3_authDigestPreimageXdr"]);
  await check("digest: step 4 digest", () => toHex(digest.digest) === s["4_authDigest"]);
  await check("digest: step 5 challenge", () => digest.challenge === s["5_challenge"]);
  await check("digest: step 6 authenticator data", () => toHex(authData) === s["6_authenticatorData"]);
  await check("digest: step 7 client data", () => clientData === s["7_clientDataJSON"]);
  await check("digest: step 8 signed message", () => toHex(webAuthnSignedMessage(authData, clientData)) === s["8_signedMessage"]);
  await check("digest: step 9 signature is low-S", () => isLowS(fromHex(s["9_rawSignatureRS"]!)));
  await check("digest: step 9 signature verifies in this browser's WebCrypto", async () => {
    const key = await input.subtle.importKey("raw", fromHex(v.inputs.publicKey65) as Uint8Array<ArrayBuffer>, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return input.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromHex(s["9_rawSignatureRS"]!) as Uint8Array<ArrayBuffer>, fromHex(s["8_signedMessage"]!) as Uint8Array<ArrayBuffer>);
  });
  await check("digest: step 10 signature data", () => toBase64(webAuthnSigDataScVal({ signature: fromHex(s["9_rawSignatureRS"]!), authenticatorData: authData, clientDataJson: clientData }).toXDR()) === s["10_webAuthnSigDataXdr"]);
  const sigData = webAuthnSigDataScVal({ signature: fromHex(s["9_rawSignatureRS"]!), authenticatorData: authData, clientDataJson: clientData });
  const payload = authPayloadScVal([{ signer, sigData }], v.inputs.contextRuleIds);
  await check("digest: step 11 auth payload", () => toBase64(payload.toXDR()) === s["11_authPayloadXdr"]);
  await check("digest: step 12 signed entry", () => toBase64(withExpirationAndSignature(recorded, v.signatureExpirationLedger, payload).toXDR()) === s["12_signedAuthEntryXdr"]);

  await check("a passkey's DER signature completes to the same signed entry", () => {
    const rs = fromHex(s["9_rawSignatureRS"]!);
    const signed = completeEntry({
      entry: recorded, networkPassphrase: v.network.passphrase, signatureExpirationLedger: v.signatureExpirationLedger, signer,
      assertion: { authenticatorData: authData, clientDataJson: utf8(clientData), signatureDer: derOf(rs) },
    });
    return toBase64(signed.toXDR()) === s["12_signedAuthEntryXdr"];
  });

  const t = v.inputs.transfer;
  const intent = { from: t.from, to: t.to, amount: BigInt(t.amountBaseUnits) };
  await check("guard: accepts exactly the transfer the entry says", () => { verifyTransferEntry(recorded, intent, input.usdc); return true; });
  await check("guard: refuses one base unit more", () => { try { verifyTransferEntry(recorded, { ...intent, amount: intent.amount + 1n }, input.usdc); return false; } catch { return true; } });
  await check("guard: refuses another person", () => { try { verifyTransferEntry(recorded, { ...intent, to: v.inputs.smartAccount }, input.usdc); return false; } catch { return true; } });
  await check("guard: refuses another token contract", () => { try { verifyTransferEntry(recorded, intent, v.inputs.smartAccount); return false; } catch { return true; } });

  await check("this browser makes P-256 signatures that normalise to low-S and still verify", async () => {
    const pair = await input.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    for (let i = 0; i < 8; i++) {
      const message = crypto.getRandomValues(new Uint8Array(40));
      const raw = new Uint8Array(await input.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message));
      const low = normalizeLowS(raw);
      if (!isLowS(low) || !(await input.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, low as Uint8Array<ArrayBuffer>, message))) return false;
    }
    return true;
  });

  const passed = checks.filter((c) => c.ok).length;
  return { passed, total: checks.length, checks };
}

/** r || s as a DER SEQUENCE of two INTEGERs, the way a passkey returns it. */
function derOf(rs: Uint8Array): Uint8Array {
  const int = (b: Uint8Array): number[] => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const body = [...b.slice(i)];
    if (body[0]! >= 0x80) body.unshift(0);
    return [0x02, body.length, ...body];
  };
  const r = int(rs.slice(0, 32));
  const s = int(rs.slice(32));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

