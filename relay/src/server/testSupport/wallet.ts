/** Test-only: a wallet with a software passkey that signs the relay's signed requests, as the Mac app does. */
import { randomBytes } from "node:crypto";
import type { KeyObject } from "node:crypto";
import {
  FLAG_UP, FLAG_UV, base64UrlNoPad, buildAssertion, generateSoftwarePasskey, sha256, webAuthnKeyData,
} from "../../smartAccount.js";
import { signedMessage, type SignedAction, type SignedFields } from "../signedRequest.js";
import type { Harness } from "./harness.js";

export interface SignOptions {
  nonce?: string;
  /** Seconds from now. Default 120. */
  lifetime?: number;
  flags?: number;
  /** Sign this action and subject instead of the ones the request is sent for. */
  signAs?: { action?: SignedAction; subject?: string; address?: string };
  clientDataType?: string;
  /** Replace the key the assertion is signed with (a thief's key). */
  signWith?: KeyObject;
}

export class TestWallet {
  readonly passkey = generateSoftwarePasskey();
  readonly credentialId = randomBytes(16);
  address = "";

  /** Predicts the address like the app does (no deploy). */
  static async create(h: Harness): Promise<TestWallet> {
    const w = new TestWallet();
    w.address = await h.chain.predictAddress(webAuthnKeyData(w.passkey.publicKey65, w.credentialId));
    return w;
  }

  fields(h: Harness, action: SignedAction, subject: string, o: SignOptions = {}): SignedFields {
    const nonce = o.nonce ?? randomBytes(12).toString("hex");
    const expiresAt = Math.floor(h.clock.now / 1000) + (o.lifetime ?? 120);
    const signedAddress = o.signAs?.address ?? this.address;
    const message = signedMessage(o.signAs?.action ?? action, signedAddress, o.signAs?.subject ?? subject, nonce, expiresAt);
    const challenge = base64UrlNoPad(sha256(Buffer.from(message)));
    const a = buildAssertion(o.signWith ?? this.passkey.privateKey, challenge, {
      rpId: "hiy.test", origin: "https://hiy.test", flags: o.flags ?? FLAG_UP | FLAG_UV, ...(o.clientDataType ? { clientDataType: o.clientDataType } : {}),
    });
    return {
      address: this.address, publicKey: this.passkey.publicKey65.toString("hex"), credentialId: this.credentialId.toString("hex"), nonce, expiresAt,
      assertion: {
        authenticatorData: a.authenticatorData.toString("base64"), clientDataJson: Buffer.from(a.clientDataJson).toString("base64"), signature: a.signature.toString("base64"),
      },
    };
  }

  body(h: Harness, action: SignedAction, tag: string, o: SignOptions = {}): Record<string, unknown> {
    return { tag, ...this.fields(h, action, tag.replace(/^@/, "").toLowerCase(), o) };
  }
}
