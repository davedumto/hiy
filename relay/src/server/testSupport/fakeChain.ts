/** Test-only: a ChainGateway that never touches the network and records what it was asked to do. */
import { createHash, createPublicKey, verify } from "node:crypto";
import { Address, Networks, StrKey, scValToNative } from "@stellar/stellar-sdk";
import { ApiError } from "../errors.js";
import type { ChainClaim, ChainGateway, SentTransfer, TxOutcome } from "../chain.js";
import { ESCROW_ERROR, attestationDigest, type CallSpec } from "../escrow.js";
import type { TransferParams } from "../transfer.js";
import { buildEntry, invocation } from "./entries.js";

const sha = (text: string): Buffer => createHash("sha256").update(text).digest();

/** A valid C address derived from `seed`. */
export const contractAddress = (seed: string): string => StrKey.encodeContract(sha(`contract:${seed}`));
/** A valid G address derived from `seed`. */
export const accountAddress = (seed: string): string => StrKey.encodeEd25519PublicKey(sha(`account:${seed}`));

export class FakeChain implements ChainGateway {
  readonly networkPassphrase = Networks.TESTNET;
  readonly usdcSac = contractAddress("usdc-sac");
  readonly factory = contractAddress("factory");

  readonly escrow = contractAddress("escrow");

  ledger = 1_000;
  /** The ledger close time, in unix seconds, as the fake escrow sees it. */
  chainTime = 1_700_000_000;
  /** Public key (hex) the fake escrow trusts for attestations, like the contract's constructor argument. */
  attesterPublicKeyHex: string | undefined;
  /** The fake escrow's claims, keyed by claim id. */
  readonly claims = new Map<string, ChainClaim>();
  /** Fails the next refund/claim call with this error (a relayer or network outage), then clears. */
  executeError: ApiError | undefined;
  /** Addresses that "exist on chain". */
  readonly deployed = new Set<string>();
  /** Every call, in order, as "method" or "method:detail". */
  readonly calls: string[] = [];
  /** The contract each refund was sent to, in order. */
  readonly refundTargets: string[] = [];
  /** Results to hand out, or errors to throw, set by tests. */
  recordError: ApiError | undefined;
  submitError: ApiError | undefined;
  deployError: ApiError | undefined;
  /** Throws a raw (non-ApiError) exception from predictAddress, to test that nothing leaks. */
  predictCrash: Error | undefined;
  /** Makes recordTransfer return an entry for different parameters, as a misbehaving RPC would. */
  recordAs: ((t: TransferParams) => TransferParams) | undefined;
  /** Makes predictAddress return this instead of an address. */
  predictReturns: string | undefined;
  sendOutcome: TxOutcome = { status: "success" };
  /** What getTransaction returns, per hash. */
  readonly transactions = new Map<string, TxOutcome>();
  /** Delays, to make concurrent requests overlap in tests. */
  delayMs = 0;

  private counter = 0;
  private nonceCounter = 1_000_000n;

  count(method: string): number {
    return this.calls.filter((c) => c === method || c.startsWith(`${method}:`)).length;
  }

  async latestLedger(): Promise<number> {
    this.calls.push("latestLedger");
    return this.ledger;
  }

  async predictAddress(keyData: Uint8Array): Promise<string> {
    this.calls.push("predictAddress");
    if (this.predictCrash) throw this.predictCrash;
    if (this.predictReturns !== undefined) return this.predictReturns;
    return contractAddress(`account:${Buffer.from(keyData).toString("hex")}`);
  }

  /** Balances the fake reports, in base units. A wallet not in the map has none. */
  readonly balances = new Map<string, bigint>();

  async balanceOf(address: string): Promise<bigint> {
    this.calls.push("balanceOf");
    return this.balances.get(address) ?? 0n;
  }

  async contractExists(address: string): Promise<boolean> {
    this.calls.push("contractExists");
    return this.deployed.has(address);
  }

  async deployAccount(keyData: Uint8Array): Promise<{ address: string; txHash: string }> {
    this.calls.push("deployAccount");
    await this.wait();
    if (this.deployError) throw this.deployError;
    const address = contractAddress(`account:${Buffer.from(keyData).toString("hex")}`);
    this.deployed.add(address);
    return { address, txHash: this.nextHash() };
  }

  async recordTransfer(t: TransferParams): Promise<{ entryXdr: string; latestLedger: number }> {
    this.calls.push("recordTransfer");
    await this.wait();
    if (this.recordError) throw this.recordError;
    const entry = buildEntry({ transfer: this.recordAs ? this.recordAs(t) : t, contract: this.usdcSac, nonce: this.nonceCounter++, credentialsAddress: t.from });
    return { entryXdr: entry.toXDR("base64"), latestLedger: this.ledger };
  }

  async submitTransfer(_t: TransferParams, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer> {
    this.calls.push(`submitTransfer:${signedEntryXdr.slice(0, 12)}`);
    await this.wait();
    if (this.submitError) throw this.submitError;
    const txHash = this.nextHash();
    onSent(txHash);
    this.transactions.set(txHash, this.sendOutcome);
    return { txHash, outcome: this.sendOutcome };
  }

  // --- the escrow, in memory, with the contract's rules (contracts/escrow) ----------------------

  async recordCall(call: CallSpec): Promise<{ entryXdr: string; latestLedger: number }> {
    this.calls.push(`recordCall:${call.fn}`);
    await this.wait();
    if (this.recordError) throw this.recordError;
    this.checkCall(call, false);
    const account = call.fn === "create_claim" ? Address.fromScVal(call.args[0]!).toString() : Address.fromScVal(call.args[1]!).toString();
    const subs =
      call.fn === "create_claim"
        ? [invocation(this.usdcSac, "transfer", [call.args[0]!, Address.fromString(this.escrow).toScVal(), call.args[3]!])]
        : [];
    const root = invocation(call.contract, call.fn, call.args, subs);
    const entry = buildEntry({ transfer: { from: account, to: account, amount: 1n }, contract: call.contract, nonce: this.nonceCounter++, credentialsAddress: account });
    // buildEntry only builds a plain call; swap in the real tree.
    const withRoot = new (entry.constructor as new (a: object) => typeof entry)({ credentials: entry.credentials, rootInvocation: root });
    return { entryXdr: withRoot.toXDR("base64"), latestLedger: this.ledger };
  }

  async submitCall(call: CallSpec, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer> {
    this.calls.push(`submitCall:${call.fn}`);
    await this.wait();
    if (this.submitError) throw this.submitError;
    this.checkCall(call, true);
    return this.land(call, onSent);
  }

  /** Every faucet send, in order. */
  readonly faucetSends: Array<{ to: string; amount: bigint }> = [];
  faucetError: ApiError | undefined;

  async sendFaucet(to: string, amount: bigint): Promise<SentTransfer> {
    this.calls.push("sendFaucet");
    await this.wait();
    if (this.faucetError) throw this.faucetError;
    this.faucetSends.push({ to, amount });
    const txHash = this.nextHash();
    this.transactions.set(txHash, this.sendOutcome);
    return { txHash, outcome: this.sendOutcome };
  }

  async executeCall(call: CallSpec, onSent?: (txHash: string) => void): Promise<SentTransfer> {
    this.calls.push(`executeCall:${call.fn}`);
    if (call.fn === "refund") this.refundTargets.push(call.contract);
    await this.wait();
    if (this.executeError) {
      const e = this.executeError;
      this.executeError = undefined;
      throw e;
    }
    this.checkCall(call, true);
    return this.land(call, onSent);
  }

  async readClaim(_escrow: string, claimId: string): Promise<ChainClaim | undefined> {
    this.calls.push("readClaim");
    const d = this.claims.get(claimId);
    return d && { ...d };
  }

  private land(call: CallSpec, onSent?: (txHash: string) => void): SentTransfer {
    const txHash = this.nextHash();
    onSent?.(txHash);
    if (this.sendOutcome.status === "success") this.apply(call);
    this.transactions.set(txHash, this.sendOutcome);
    return { txHash, outcome: this.sendOutcome };
  }

  private fail(code: keyof typeof ESCROW_ERROR): never {
    throw new ApiError("simulation_failed", "the escrow rejected the call", { cause: `Error(Contract, #${ESCROW_ERROR[code]}) [${code}]` });
  }

  /** The contract's checks, in the contract's order. `enforce` is false for a recording simulation (no signature checks). */
  private checkCall(call: CallSpec, enforce: boolean): void {
    const claimId = Buffer.from(scValToNative(call.args[call.fn === "create_claim" ? 1 : 0]!) as Uint8Array).toString("hex");
    const existing = this.claims.get(claimId);
    if (call.fn === "create_claim") {
      if (BigInt(scValToNative(call.args[3]!) as bigint) <= 0n) this.fail("InvalidAmount");
      if (existing) this.fail("ClaimExists");
      return;
    }
    if (!existing) this.fail("NoSuchClaim");
    if (existing.state !== "open") this.fail("NotOpen");
    if (call.fn === "refund") {
      if (this.chainTime < existing.expiresAt) this.fail("NotExpired");
      return;
    }
    if (this.chainTime >= existing.expiresAt) this.fail("Expired");
    const recipient = Address.fromScVal(call.args[1]!).toString();
    const attestation = scValToNative(call.args[2]!) as Uint8Array | null | undefined;
    if (existing.recipient !== null) {
      if (existing.recipient !== recipient) this.fail("WrongRecipient");
      return;
    }
    if (!attestation) this.fail("AttestationRequired");
    const validUntil = BigInt(scValToNative(call.args[3]!) as bigint);
    if (BigInt(this.chainTime) > validUntil) this.fail("AttestationExpired");
    if (!enforce) return;
    if (!this.attesterPublicKeyHex) throw new Error("FakeChain.attesterPublicKeyHex is not set");
    const digest = attestationDigest({ op: call.fn as "accept" | "decline", escrow: this.escrow, claimId, recipient, validUntil });
    const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(this.attesterPublicKeyHex, "hex")]), format: "der", type: "spki" });
    if (!verify(null, digest, key, Buffer.from(attestation))) {
      throw new ApiError("simulation_failed", "the escrow rejected the call", { cause: "Error(Crypto, InvalidInput) failed ED25519 verification" });
    }
  }

  private apply(call: CallSpec): void {
    if (call.fn === "create_claim") {
      const claimId = Buffer.from(scValToNative(call.args[1]!) as Uint8Array).toString("hex");
      const recipient = scValToNative(call.args[2]!) as string | null | undefined;
      this.claims.set(claimId, {
        sender: Address.fromScVal(call.args[0]!).toString(),
        recipient: recipient ?? null,
        amount: BigInt(scValToNative(call.args[3]!) as bigint),
        createdAt: this.chainTime,
        expiresAt: this.chainTime + 86_400,
        state: "open",
      });
      return;
    }
    const claimId = Buffer.from(scValToNative(call.args[0]!) as Uint8Array).toString("hex");
    const d = this.claims.get(claimId)!;
    d.state = call.fn === "accept" ? "accepted" : call.fn === "decline" ? "declined" : "refunded";
  }

  async getTransaction(txHash: string): Promise<TxOutcome> {
    this.calls.push("getTransaction");
    return this.transactions.get(txHash) ?? { status: "pending" };
  }

  /** A well-formed transaction hash. */
  nextHash(): string {
    this.counter += 1;
    return createHash("sha256").update(`tx:${this.counter}`).digest("hex");
  }

  private async wait(): Promise<void> {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
  }
}
