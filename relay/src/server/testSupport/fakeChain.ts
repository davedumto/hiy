/** Test-only: a ChainGateway that never touches the network and records what it was asked to do. */
import { createHash } from "node:crypto";
import { Networks, StrKey } from "@stellar/stellar-sdk";
import { ApiError } from "../errors.js";
import type { ChainGateway, SentTransfer, TxOutcome } from "../chain.js";
import type { TransferParams } from "../transfer.js";
import { buildEntry } from "./entries.js";

const sha = (text: string): Buffer => createHash("sha256").update(text).digest();

/** A valid C address derived from `seed`. */
export const contractAddress = (seed: string): string => StrKey.encodeContract(sha(`contract:${seed}`));
/** A valid G address derived from `seed`. */
export const accountAddress = (seed: string): string => StrKey.encodeEd25519PublicKey(sha(`account:${seed}`));

export class FakeChain implements ChainGateway {
  readonly networkPassphrase = Networks.TESTNET;
  readonly usdcSac = contractAddress("usdc-sac");
  readonly factory = contractAddress("factory");

  ledger = 1_000;
  /** Addresses that "exist on chain". */
  readonly deployed = new Set<string>();
  /** Every call, in order, as "method" or "method:detail". */
  readonly calls: string[] = [];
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
