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
import { ESCROW_FUNCTIONS, type CallSpec } from "./escrow.js";
import { ApiError } from "./errors.js";
import { TRANSFER_FUNCTION, transferArgs, type TransferParams } from "./transfer.js";

/** What an authorization entry must contain: one call, and exactly these sub-calls (each with none of its own). */
export interface ExpectedInvocation {
  call: CallSpec;
  subs?: CallSpec[];
}

export const DEPLOY_FUNCTION = "deploy";
export const PREDICT_FUNCTION = "predict_address";

export interface PolicyConfig {
  usdcSac: string;
  factory: string;
  /** The escrow (D-041). Absent when none is deployed: every escrow call is then denied. */
  escrow?: string | undefined;
  /** True for an account recorded after the factory deployed it. */
  isKnownAccount: (address: string) => boolean;
}

export class Policy {
  constructor(private readonly config: PolicyConfig) {}

  /** The contract and function the relay is about to invoke. */
  assertCall(contract: string, fn: string): void {
    const allowed =
      (contract === this.config.usdcSac && fn === TRANSFER_FUNCTION) ||
      (contract === this.config.factory && (fn === DEPLOY_FUNCTION || fn === PREDICT_FUNCTION)) ||
      (this.config.escrow !== undefined && contract === this.config.escrow && ESCROW_FUNCTIONS.includes(fn));
    if (!allowed) throw new ApiError("policy_denied", `the relay does not call ${fn} on ${contract}`);
  }

  /** `from` must be an account this relay's factory deployed. */
  assertKnownAccount(address: string): void {
    if (!this.config.isKnownAccount(address)) {
      throw new ApiError("policy_denied", "from is not an account deployed through this relay's factory");
    }
  }

  /**
   * The entry the RPC recorded must be exactly: v2 credentials for `account`, the one root call `expected.call`, and
   * exactly the sub-calls in `expected.subs` (none, if absent), each of them a plain call with no sub-calls of its own.
   * Arguments are compared as XDR, so nothing the user signs can differ from what was asked.
   */
  assertEntryMatches(entry: xdr.SorobanAuthorizationEntry, account: string, expected: ExpectedInvocation): void {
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
    if (credentials.address.toString() !== account) deny("credentials are for a different address");

    const check = (invocation: xdr.SorobanAuthorizedInvocation, call: CallSpec, where: string): void => {
      if (invocation.function.type !== "sorobanAuthorizedFunctionTypeContractFn") deny(`${where} is not a contract call`);
      const fn = invocation.function.contractFn;
      if (Address.fromScAddress(fn.contractAddress).toString() !== call.contract) deny(`${where}: contract is not ${call.label ?? call.contract}`);
      if (String(fn.functionName) !== call.fn) deny(`${where}: function is not ${call.fn}`);
      if (fn.args.length !== call.args.length) deny(`${where}: ${call.fn} has the wrong number of arguments`);
      call.args.forEach((arg, i) => {
        if (fn.args[i]!.toXDR("base64") !== arg.toXDR("base64")) deny(`${where}: argument ${call.argNames?.[i] ?? i + 1} differs from the request`);
      });
    };

    const root = entry.rootInvocation;
    check(root, expected.call, "root");
    const subs = expected.subs ?? [];
    if (root.subInvocations.length !== subs.length) deny(`it has ${root.subInvocations.length} sub-invocations, expected ${subs.length}`);
    subs.forEach((sub, i) => {
      const found = root.subInvocations[i]!;
      check(found, sub, `sub-invocation ${i + 1}`);
      if (found.subInvocations.length !== 0) deny(`sub-invocation ${i + 1} has sub-invocations of its own`);
    });
  }

  /** v1 form: `transfer(from, to, amount)` on the USDC SAC, nothing else. */
  assertEntryMatchesTransfer(entry: xdr.SorobanAuthorizationEntry, t: TransferParams): void {
    this.assertEntryMatches(entry, t.from, { call: this.transferCall(t) });
  }

  /** `transfer(from, to, amount)` on the canonical USDC SAC, as the relay builds and expects it. */
  transferCall(t: TransferParams): CallSpec {
    return { contract: this.config.usdcSac, fn: TRANSFER_FUNCTION, args: transferArgs(t), label: "the USDC SAC", argNames: ["from", "to", "amount"] };
  }
}
