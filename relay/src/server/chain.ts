/**
 * The relay's view of the Stellar network. `ChainGateway` is the seam the services depend on; the
 * unit tests use a fake, the integration test and `main.ts` use `StellarGateway`.
 *
 * Failures are thrown as `ApiError`s with the final code and a decoded `cause`, so nothing above this
 * file needs to know about RPC response shapes.
 */
import { Address, Contract, rpc, xdr, type Keypair } from "@stellar/stellar-sdk";
import type { Deployments } from "../deployments.js";
import { annotate, describeTransactionResult, explainSimulationFailure } from "../diagnostics.js";
import { entryFromBase64 } from "../entries.js";
import { externalSignerScVal } from "../smartAccount.js";
import { buildTx, describeError, type Network } from "../stellar.js";
import { ApiError } from "./errors.js";
import { KeyedMutex } from "./mutex.js";
import { DEPLOY_FUNCTION, PREDICT_FUNCTION, type Policy } from "./policy.js";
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

export interface ChainGateway {
  readonly networkPassphrase: string;
  latestLedger(): Promise<number>;
  predictAddress(keyData: Uint8Array): Promise<string>;
  contractExists(address: string): Promise<boolean>;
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

  constructor(o: StellarGatewayOptions) {
    this.net = o.net;
    this.relay = o.relay;
    this.factory = o.deployments.contracts.accountFactory.id;
    this.verifier = o.deployments.contracts.webauthnVerifier.id;
    this.usdcSac = o.usdcSac;
    this.policy = o.policy;
    this.pollSeconds = o.pollSeconds;
    this.mutex = o.mutex ?? new KeyedMutex();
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
    const sim = await this.simulate(this.transferCall(t), undefined, true);
    if (!rpc.Api.isSimulationSuccess(sim)) throw this.simulationFailure(sim, "the transfer cannot be simulated");
    const auth = sim.result?.auth ?? [];
    if (auth.length !== 1) {
      throw new ApiError("simulation_failed", `expected exactly one authorization entry, the simulation returned ${auth.length}`);
    }
    return { entryXdr: auth[0]!.toXDR("base64"), latestLedger: sim.latestLedger };
  }

  async submitTransfer(t: TransferParams, signedEntryXdr: string, onSent: (txHash: string) => void): Promise<SentTransfer> {
    const op = this.transferCall(t, [entryFromBase64(signedEntryXdr)]);
    const { txHash, outcome } = await this.execute(op, "enforce", onSent);
    return { txHash, outcome };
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

  private transferCall(t: TransferParams, auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation {
    this.policy.assertCall(this.usdcSac, TRANSFER_FUNCTION);
    return callOperation(this.usdcSac, TRANSFER_FUNCTION, transferArgs(t), auth);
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
  ): Promise<SentTransfer & { returnValue?: xdr.ScVal }> {
    return this.mutex.run(SOURCE_LOCK, async () => {
      const tx = await this.network(() => buildTx(this.net, this.relay, op));
      const sim = await this.network(() => this.net.rpc.simulateTransaction(tx, undefined, authMode));
      if (!rpc.Api.isSimulationSuccess(sim)) throw this.simulationFailure(sim, "simulation failed");
      const ready = rpc.assembleTransaction(tx, sim).build();
      ready.sign(this.relay);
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
    });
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
