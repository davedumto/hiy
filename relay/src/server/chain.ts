/**
 * The relay's view of the Stellar network. `ChainGateway` is the seam the services depend on; the
 * unit tests use a fake, the integration test and `main.ts` use `StellarGateway`.
 *
 * Failures are thrown as `ApiError`s with the final code and a decoded `cause`, so nothing above this
 * file needs to know about RPC response shapes.
 */
import { Address, Contract, rpc, scValToNative, xdr, type Keypair } from "@stellar/stellar-sdk";
import type { Deployments } from "../deployments.js";
import { annotate, describeTransactionResult, explainSimulationFailure } from "../diagnostics.js";
import { entryFromBase64 } from "../entries.js";
import { externalSignerScVal } from "../smartAccount.js";
import { buildTx, describeError, sacBalance, type Network } from "../stellar.js";
import { ApiError } from "./errors.js";
import { SenderPool } from "./senders.js";
import { KeyedMutex } from "./mutex.js";
import { DEPLOY_FUNCTION, PREDICT_FUNCTION, type Policy } from "./policy.js";
import { ESCROW_ERROR, callOp, getClaimCall, type CallSpec } from "./escrow.js";
import { TRANSFER_FUNCTION, callOperation, transferArgs, type TransferParams } from "./transfer.js";

/** One account per passkey: the factory salt is fixed (docs/relay-v1.md). */
export const ACCOUNT_SALT = 0;

export type TxOutcome =
  | { status: "success" }
  | { status: "pending" }
  | { status: "failed"; cause: string };

export interface SentTransfer {
  txHash: string;
  outcome: TxOutcome;
}

/** A claim as the escrow contract holds it. The contract's state is the truth; the relay's records only follow it. */
export interface ChainClaim {
  sender: string;
  recipient: string | null;
  /** Base units. */
  amount: bigint;
  createdAt: number;
  expiresAt: number;
  state: "open" | "accepted" | "declined" | "refunded";
}

export interface ChainGateway {
  readonly networkPassphrase: string;
  latestLedger(): Promise<number>;
  predictAddress(keyData: Uint8Array): Promise<string>;
  contractExists(address: string): Promise<boolean>;
  /** The canonical USDC balance of a wallet, in base units. Read only. */
  balanceOf(address: string): Promise<bigint>;
  /** Deploys through the factory and waits for confirmation. Throws if it does not confirm. */
  deployAccount(keyData: Uint8Array): Promise<{ address: string; txHash: string }>;
  /** Recording-mode simulation: the one authorization entry the account has to sign. */
  recordTransfer(t: TransferParams): Promise<{ entryXdr: string; latestLedger: number }>;
  /**
   * Enforcing simulation of the signed entry, then send and poll. Throws `simulation_failed` before
   * anything is sent. `onSent` runs as soon as the network has accepted the transaction, before the
   * poll, so the caller can store the hash.
   */
  submitTransfer(t: TransferParams, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer>;
  getTransaction(txHash: string): Promise<TxOutcome>;
  /** Recording-mode simulation of any allowed call: the one authorization entry the signer has to sign. */
  recordCall(call: CallSpec): Promise<{ entryXdr: string; latestLedger: number }>;
  /** Like `submitTransfer` for any allowed call. */
  submitCall(call: CallSpec, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer>;
  /**
   * Sends an allowed call that needs no user signature (an attested claim, a refund): enforcing simulation, then
   * send and poll. Throws `simulation_failed` before anything is sent, with the contract's error named in `cause`.
   */
  executeCall(call: CallSpec, onSent?: (txHash: string) => void): Promise<SentTransfer>;
  /** Reads a claim from the contract. Undefined when the contract has no such claim. */
  readClaim(escrow: string, claimId: string): Promise<ChainClaim | undefined>;
  /** Testnet faucet: sends `amount` USDC from the relay's own account to `to`. Needs no one's signature. */
  sendFaucet(to: string, amount: bigint): Promise<SentTransfer>;
}

export interface StellarGatewayOptions {
  net: Network;
  /** The source and fee payer of every transaction (D-002). */
  relay: Keypair;
  deployments: Deployments;
  usdcSac: string;
  policy: Policy;
  /** Seconds to wait for a transaction to be confirmed. */
  pollSeconds: number;
  /** Shared so that all sends from the relay account queue up. */
  mutex?: KeyedMutex;
  /**
   * Sender accounts (D-092). When there are some, every transaction that needs no particular source goes out from a free
   * one, so many run at once. The faucet keeps the relay account, which is its sender.
   */
  senders?: SenderPool;
}

/**
 * The RPC client reports a missing contract by throwing a plain object `{ code: 404, message }`
 * (measured against testnet); a transport failure is a real Error. Only the first means "not deployed".
 */
export function isContractNotFound(e: unknown): boolean {
  return typeof e === "object" && e !== null && !(e instanceof Error) && (e as { code?: unknown }).code === 404;
}

const SOURCE_LOCK = "relay-source-account";
const MAX_CAUSE = 800;

export class StellarGateway implements ChainGateway {
  private readonly net: Network;
  private readonly relay: Keypair;
  private readonly factory: string;
  private readonly verifier: string;
  private readonly usdcSac: string;
  private readonly policy: Policy;
  private readonly pollSeconds: number;
  private readonly mutex: KeyedMutex;
  private readonly senders: SenderPool | undefined;

  constructor(o: StellarGatewayOptions) {
    this.net = o.net;
    this.relay = o.relay;
    this.factory = o.deployments.contracts.accountFactory.id;
    this.verifier = o.deployments.contracts.webauthnVerifier.id;
    this.usdcSac = o.usdcSac;
    this.policy = o.policy;
    this.pollSeconds = o.pollSeconds;
    this.mutex = o.mutex ?? new KeyedMutex();
    this.senders = o.senders;
  }

  get networkPassphrase(): string {
    return this.net.passphrase;
  }

  async latestLedger(): Promise<number> {
    return (await this.network(() => this.net.rpc.getLatestLedger())).sequence;
  }

  async predictAddress(keyData: Uint8Array): Promise<string> {
    const op = this.factoryCall(PREDICT_FUNCTION, keyData);
    const sim = await this.simulate(op);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw this.simulationFailure(sim, "predict_address failed");
    return Address.fromScVal(sim.result.retval).toString();
  }

  async balanceOf(address: string): Promise<bigint> {
    try {
      return await this.network(() => sacBalance(this.net, this.usdcSac, Address.fromString(address), this.relay));
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw this.networkError(e);
    }
  }

  async contractExists(address: string): Promise<boolean> {
    try {
      await this.net.rpc.getContractData(Address.fromString(address), xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
      return true;
    } catch (e) {
      if (isContractNotFound(e)) return false;
      throw this.networkError(e);
    }
  }

  async deployAccount(keyData: Uint8Array): Promise<{ address: string; txHash: string }> {
    const sent = await this.execute(this.factoryCall(DEPLOY_FUNCTION, keyData), undefined);
    if (sent.outcome.status === "pending") {
      throw new ApiError("network_error", "the deploy transaction was sent but is not confirmed yet; retry with the same idempotencyKey", {
        cause: `transaction ${sent.txHash} not confirmed within ${this.pollSeconds} seconds`,
      });
    }
    if (sent.outcome.status === "failed") {
      throw new ApiError("transaction_failed", "the deploy transaction failed on chain", { cause: sent.outcome.cause });
    }
    const address = sent.returnValue ? Address.fromScVal(sent.returnValue).toString() : undefined;
    if (!address) throw new ApiError("internal", "the factory did not return an address");
    return { address, txHash: sent.txHash };
  }

  async recordTransfer(t: TransferParams): Promise<{ entryXdr: string; latestLedger: number }> {
    return this.recordCall({ contract: this.usdcSac, fn: TRANSFER_FUNCTION, args: transferArgs(t) });
  }

  async submitTransfer(t: TransferParams, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer> {
    return this.submitCall({ contract: this.usdcSac, fn: TRANSFER_FUNCTION, args: transferArgs(t) }, signedEntryXdr, onSent);
  }

  async recordCall(call: CallSpec): Promise<{ entryXdr: string; latestLedger: number }> {
    const sim = await this.simulate(this.allowed(call), undefined, true);
    if (!rpc.Api.isSimulationSuccess(sim)) throw this.simulationFailure(sim, "the call cannot be simulated");
    const auth = sim.result?.auth ?? [];
    if (auth.length !== 1) {
      throw new ApiError("simulation_failed", `expected exactly one authorization entry, the simulation returned ${auth.length}`);
    }
    return { entryXdr: auth[0]!.toXDR("base64"), latestLedger: sim.latestLedger };
  }

  async submitCall(call: CallSpec, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer> {
    this.assertAllowed(call);
    const { txHash, outcome } = await this.execute(callOp(call, [entryFromBase64(signedEntryXdr)]), "enforce", onSent);
    return { txHash, outcome };
  }

  async executeCall(call: CallSpec, onSent?: (txHash: string) => void): Promise<SentTransfer> {
    this.assertAllowed(call);
    const { txHash, outcome } = await this.execute(callOp(call), "enforce", onSent);
    return { txHash, outcome };
  }

  async sendFaucet(to: string, amount: bigint): Promise<SentTransfer> {
    this.policy.assertCall(this.usdcSac, TRANSFER_FUNCTION);
    const op = callOperation(this.usdcSac, TRANSFER_FUNCTION, transferArgs({ from: this.relay.publicKey(), to, amount }));
    // Recording mode: the relay is the source and the sender, so the host adds source-account credentials by itself.
    const { txHash, outcome } = await this.execute(op, undefined, undefined, "relay");
    return { txHash, outcome };
  }

  async readClaim(escrow: string, claimId: string): Promise<ChainClaim | undefined> {
    const sim = await this.simulate(this.allowed(getClaimCall(escrow, claimId)));
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      const failure = this.simulationFailure(sim, "get_claim failed");
      if (failure.causeText && ESCROW_NO_SUCH_CLAIM.test(failure.causeText)) return undefined;
      throw failure;
    }
    return decodeClaim(scValToNative(sim.result.retval));
  }

  async getTransaction(txHash: string): Promise<TxOutcome> {
    return this.outcomeOf(await this.network(() => this.net.rpc.getTransaction(txHash)));
  }

  // --- internals -----------------------------------------------------------

  /** The only place a factory call is built, so `policy.assertCall` cannot be forgotten. */
  private factoryCall(fn: string, keyData: Uint8Array): xdr.Operation {
    this.policy.assertCall(this.factory, fn);
    const signer = externalSignerScVal(this.verifier, keyData);
    const args = [xdr.ScVal.scvVec([signer]), xdr.ScVal.scvMap([]), xdr.ScVal.scvU32(ACCOUNT_SALT)];
    return new Contract(this.factory).call(fn, ...args);
  }

  /** The only place a call from a service is checked against the allowlist before an operation is built from it. */
  private assertAllowed(call: CallSpec): void {
    this.policy.assertCall(call.contract, call.fn);
  }

  private allowed(call: CallSpec): xdr.Operation {
    this.assertAllowed(call);
    return callOp(call);
  }

  private async simulate(op: xdr.Operation, authMode?: "enforce", useUpgradedAuth?: boolean): Promise<rpc.Api.SimulateTransactionResponse> {
    const tx = await this.network(() => buildTx(this.net, this.relay, op));
    return this.network(() => this.net.rpc.simulateTransaction(tx, undefined, authMode, useUpgradedAuth));
  }

  /**
   * Build, simulate, assemble, sign, send and poll one transaction, with the relay account as source.
   * Runs under a lock because the source account's sequence number only advances when a transaction is
   * confirmed: two concurrent sends would both use the same one.
   */
  private execute(
    op: xdr.Operation,
    authMode: "enforce" | undefined,
    onSent?: (txHash: string) => void,
    source: "any" | "relay" = "any",
  ): Promise<SentTransfer & { returnValue?: xdr.ScVal }> {
    if (this.senders && source === "any") return this.senders.lease((account) => this.send(account, op, authMode, onSent));
    return this.mutex.run(SOURCE_LOCK, () => this.send(this.relay, op, authMode, onSent));
  }

  private async send(
    source: Keypair,
    op: xdr.Operation,
    authMode: "enforce" | undefined,
    onSent?: (txHash: string) => void,
  ): Promise<SentTransfer & { returnValue?: xdr.ScVal }> {
    {
      const tx = await this.network(() => buildTx(this.net, source, op));
      const sim = await this.network(() => this.net.rpc.simulateTransaction(tx, undefined, authMode));
      if (!rpc.Api.isSimulationSuccess(sim)) throw this.simulationFailure(sim, "simulation failed");
      const ready = rpc.assembleTransaction(tx, sim).build();
      ready.sign(source);
      const sent = await this.network(() => this.net.rpc.sendTransaction(ready));
      if (sent.status === "ERROR") {
        const cause = sent.errorResult ? describeTransactionResult(sent.errorResult) : "unknown";
        throw new ApiError("network_error", "the network rejected the transaction before including it", { cause });
      }
      if (sent.status === "TRY_AGAIN_LATER") {
        throw new ApiError("network_error", "the network is busy; try again shortly", { cause: "sendTransaction returned TRY_AGAIN_LATER" });
      }
      onSent?.(sent.hash);
      const done = await this.network(() => this.net.rpc.pollTransaction(sent.hash, { attempts: this.pollSeconds }));
      const returnValue = done.status === rpc.Api.GetTransactionStatus.SUCCESS ? done.returnValue : undefined;
      return { txHash: sent.hash, outcome: this.outcomeOf(done), ...(returnValue ? { returnValue } : {}) };
    }
  }

  private outcomeOf(r: rpc.Api.GetTransactionResponse): TxOutcome {
    if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) return { status: "success" };
    if (r.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return { status: "pending" };
    return { status: "failed", cause: explainSimulationFailure(describeTransactionResult(r.resultXdr), r.diagnosticEventsXdr) };
  }

  private simulationFailure(sim: rpc.Api.SimulateTransactionResponse, message: string): ApiError {
    const headline = rpc.Api.isSimulationError(sim) ? sim.error : "the simulation did not succeed";
    return new ApiError("simulation_failed", message, { cause: explainSimulationFailure(annotate(headline), sim.events) });
  }

  private networkError(e: unknown): ApiError {
    return new ApiError("network_error", "the Stellar network request failed", { cause: describeError(e).slice(0, MAX_CAUSE) });
  }

  /** Runs a network call; anything it throws that is not already an ApiError becomes `network_error`. */
  private async network<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw e instanceof ApiError ? e : this.networkError(e);
    }
  }
}

/** The contract error `NoSuchClaim` as it appears in a decoded simulation failure (number from contracts/escrow). */
const ESCROW_NO_SUCH_CLAIM = new RegExp(`Error\\(Contract, #${ESCROW_ERROR.NoSuchClaim}\\)`);

const CLAIM_STATES = ["open", "accepted", "declined", "refunded"] as const;

/** Turns the native value of a `Claim` struct into a `ChainClaim`. Throws on a shape it does not know, so a changed contract is loud. */
export function decodeClaim(native: unknown): ChainClaim {
  const d = native as Record<string, unknown> | null;
  if (!d || typeof d !== "object") throw new ApiError("internal", "the escrow returned something that is not a claim");
  const rawState = Array.isArray(d["state"]) ? d["state"][0] : d["state"];
  const state = String(rawState).toLowerCase();
  if (!(CLAIM_STATES as readonly string[]).includes(state)) throw new ApiError("internal", `unknown claim state ${String(rawState)}`);
  const recipient = d["recipient"];
  return {
    sender: String(d["sender"]),
    recipient: recipient === null || recipient === undefined ? null : String(recipient),
    amount: BigInt(d["amount"] as bigint | number | string),
    createdAt: Number(d["created_at"]),
    expiresAt: Number(d["expires_at"]),
    state: state as ChainClaim["state"],
  };
}
