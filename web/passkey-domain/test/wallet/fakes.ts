/** A software authenticator and a fake relay for the onboarding tests: real P-256 signatures, real address derivation, no browser. */
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { derToRawLowS, fromHex, normalizeTag, toHex } from "../../../../shared/core/src/index.ts";
import { deriveAddress } from "../../src/wallet/address.ts";
import { RelayError, type BalanceReading, type RelayClient, type WalletDescriptor } from "../../src/wallet/relayClient.ts";
import { PasskeyError, type Assertion, type CreatedPasskey, type PasskeyApi } from "../../src/wallet/webauthn.ts";

export const RP_ID = "hiy-passkey.vercel.app";

interface Stored {
  id: Uint8Array;
  publicKey65: Uint8Array;
  privateKey: KeyObject;
}

export function spkiOf(publicKey: KeyObject): Uint8Array {
  return new Uint8Array(publicKey.export({ format: "der", type: "spki" }));
}

export function point65(publicKey: KeyObject): Uint8Array {
  const jwk = publicKey.export({ format: "jwk" });
  return Uint8Array.from(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]));
}

/** What an authenticator signs for a challenge: flags up+verified, client data with the challenge, an ECDSA signature. */
export function assertWith(privateKey: KeyObject, id: Uint8Array, challenge: Uint8Array, opts: { flags?: number; type?: string } = {}): Assertion {
  const authenticatorData = Uint8Array.from(Buffer.concat([createHash("sha256").update(RP_ID).digest(), Buffer.from([opts.flags ?? 0x05]), Buffer.from([0, 0, 0, 1])]));
  const clientDataJson = new TextEncoder().encode(JSON.stringify({ type: opts.type ?? "webauthn.get", challenge: Buffer.from(challenge).toString("base64url"), origin: `https://${RP_ID}` }));
  const signed = Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJson).digest()]);
  const der = sign("sha256", signed, privateKey);
  return { credentialId: id, authenticatorData, clientDataJson, signature: derToRawLowS(new Uint8Array(der)) };
}

export class SoftwareAuthenticator implements PasskeyApi {
  readonly passkeys: Stored[] = [];
  readonly calls: string[] = [];
  /** The next create/assert fails with this error (once). */
  failNext: PasskeyError | null = null;
  isSupported = true;

  supported(): boolean {
    return this.isSupported;
  }

  async create(label: string): Promise<CreatedPasskey> {
    this.calls.push(`create:${label}`);
    this.maybeFail();
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const id = new Uint8Array(randomBytes(32));
    const stored = { id, publicKey65: point65(publicKey), privateKey };
    this.passkeys.push(stored);
    return { credentialId: id, publicKey65: stored.publicKey65 };
  }

  async assert(challenge: Uint8Array, credentialId?: Uint8Array): Promise<Assertion> {
    this.calls.push(credentialId ? `assert:${toHex(credentialId)}` : "assert:any");
    this.maybeFail();
    const found = credentialId ? this.passkeys.find((p) => toHex(p.id) === toHex(credentialId)) : this.passkeys.at(-1);
    if (!found) throw new PasskeyError("cancelled", "no passkey for this site");
    return assertWith(found.privateKey, found.id, challenge);
  }

  private maybeFail(): void {
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
  }
}

/** A relay in memory. Behaviours are public fields so a test can break one thing at a time. */
export class FakeRelay implements RelayClient {
  readonly accounts = new Map<string, WalletDescriptor>();
  readonly tags = new Map<string, string>();
  readonly calls: string[] = [];
  readonly reserved: Array<{ tag: string; fields: unknown }> = [];
  balances = new Map<string, bigint>();
  /** Methods listed here throw a network error. */
  down = new Set<string>();
  /** Make predict answer with this instead of the true address. */
  predictOverride: string | null = null;
  deployOverride: string | null = null;
  reserveError: RelayError | null = null;
  clock = 1_700_000_000_000;

  private gate(method: string): void {
    this.calls.push(method);
    if (this.down.has(method)) throw new RelayError(0, "network_error", "the relay could not be reached");
  }

  async predict(credentialId: string, publicKey: string): Promise<string> {
    this.gate("predict");
    return this.predictOverride ?? deriveAddress(fromHex(publicKey), fromHex(credentialId));
  }

  async deploy(credentialId: string, publicKey: string, idempotencyKey: string): Promise<{ address: string; txHash: string | null }> {
    this.gate("deploy");
    this.calls.push(`deploy-key:${idempotencyKey}`);
    const address = this.deployOverride ?? deriveAddress(fromHex(publicKey), fromHex(credentialId));
    this.accounts.set(credentialId, { address, credentialId, publicKey });
    return { address, txHash: "ab".repeat(32) };
  }

  async byCredential(credentialId: string): Promise<WalletDescriptor | null> {
    this.gate("byCredential");
    return this.accounts.get(credentialId) ?? null;
  }

  async tagOf(address: string): Promise<string | null> {
    this.gate("tagOf");
    return this.tags.get(address) ?? null;
  }

  async reserveTag(tag: string, fields: { address: string }): Promise<{ tag: string; address: string }> {
    this.gate("reserveTag");
    this.reserved.push({ tag, fields });
    if (this.reserveError) throw this.reserveError;
    const normalized = normalizeTag(tag);
    if (normalized === null) throw new RelayError(400, "invalid_request", "bad tag");
    if ([...this.tags.values()].includes(normalized)) throw new RelayError(409, "conflict", "that tag is taken");
    this.tags.set(fields.address, normalized);
    return { tag: normalized, address: fields.address };
  }

  async balance(address: string): Promise<BalanceReading> {
    this.gate("balance");
    return { address, balance: this.balances.get(address) ?? 0n, readAt: this.clock };
  }

  /** Test money: once per wallet, like the relay. A refusal here is a RelayError the test sets. */
  faucetError: RelayError | null = null;
  readonly faucetGrants = new Set<string>();

  async faucet(account: string): Promise<{ amount: bigint; txHash: string }> {
    this.gate("faucet");
    if (this.faucetError !== null) throw this.faucetError;
    if (this.faucetGrants.has(account)) throw new RelayError(409, "conflict", "this wallet already got its test money");
    this.faucetGrants.add(account);
    this.balances.set(account, (this.balances.get(account) ?? 0n) + 100_0000000n);
    return { amount: 100_0000000n, txHash: "cd".repeat(32) };
  }
}

export { createPublicKey };
