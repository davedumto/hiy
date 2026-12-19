/**
 * What the relay will do (SPEC 4.4), checked in code rather than assumed.
 *
 * Contracts: the canonical USDC SAC, the account factory, and accounts the factory deployed.
 * Functions: `transfer` on the SAC, `deploy` (and the read-only `predict_address`) on the factory.
 * Nothing else is ever built, simulated or sent. The chain gateway asserts this before every call,
 * and the services assert it again on the data they were handed.
 */
import { Address } from "@stellar/stellar-sdk";
import type { xdr } from "@stellar/stellar-sdk";
import { inspectEntry } from "../smartAccount.js";
import { ApiError } from "./errors.js";
import { TRANSFER_FUNCTION, transferArgs, type TransferParams } from "./transfer.js";

export const DEPLOY_FUNCTION = "deploy";
export const PREDICT_FUNCTION = "predict_address";

export interface PolicyConfig {
  usdcSac: string;
  factory: string;
  /** True for an account recorded after the factory deployed it. */
  isKnownAccount: (address: string) => boolean;
}

export class Policy {
  constructor(private readonly config: PolicyConfig) {}

  /** The contract and function the relay is about to invoke. */
  assertCall(contract: string, fn: string): void {
    const allowed =
      (contract === this.config.usdcSac && fn === TRANSFER_FUNCTION) ||
      (contract === this.config.factory && (fn === DEPLOY_FUNCTION || fn === PREDICT_FUNCTION));
    if (!allowed) throw new ApiError("policy_denied", `the relay does not call ${fn} on ${contract}`);
  }

  /** `from` must be an account this relay's factory deployed. */
  assertKnownAccount(address: string): void {
    if (!this.config.isKnownAccount(address)) {
      throw new ApiError("policy_denied", "from is not an account deployed through this relay's factory");
    }
  }

  /**
   * The entry the RPC recorded must be exactly: v2 credentials for `from`, one root call
   * `transfer(from, to, amount)` on the USDC SAC, and no sub-invocations.
   */
  assertEntryMatchesTransfer(entry: xdr.SorobanAuthorizationEntry, t: TransferParams): void {
    const deny: (what: string) => never = (what) => {
      throw new ApiError("policy_denied", `recorded authorization entry rejected: ${what}`);
    };
    let credentials: ReturnType<typeof inspectEntry>;
    try {
      credentials = inspectEntry(entry);
    } catch {
      return deny("unsupported credentials type");
    }
    if (credentials.version !== "v2") deny("credentials are not address v2");
    if (credentials.address.toString() !== t.from) deny("credentials are for a different address");

    const root = entry.rootInvocation;
    if (root.subInvocations.length !== 0) deny("it has sub-invocations");
    if (root.function.type !== "sorobanAuthorizedFunctionTypeContractFn") deny("root is not a contract call");
    const call = root.function.contractFn;
    if (Address.fromScAddress(call.contractAddress).toString() !== this.config.usdcSac) deny("contract is not the USDC SAC");
    if (String(call.functionName) !== TRANSFER_FUNCTION) deny("function is not transfer");
    const expected = transferArgs(t);
    if (call.args.length !== expected.length) deny("transfer has the wrong number of arguments");
    const names = ["from", "to", "amount"];
    expected.forEach((arg, i) => {
      if (call.args[i]!.toXDR("base64") !== arg.toXDR("base64")) deny(`argument ${names[i]} differs from the request`);
    });
  }
}
