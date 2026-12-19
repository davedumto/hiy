/** The one operation the relay builds for users: a SAC `transfer(from, to, amount)`. */
import { Address, Operation, nativeToScVal, type xdr } from "@stellar/stellar-sdk";

export interface TransferParams {
  from: string;
  to: string;
  amount: bigint;
}

export const TRANSFER_FUNCTION = "transfer";

export const i128ScVal = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" });

/** The three arguments of `transfer`, exactly as the host and the client's InvocationGuard expect them. */
export function transferArgs(t: TransferParams): xdr.ScVal[] {
  return [Address.fromString(t.from).toScVal(), Address.fromString(t.to).toScVal(), i128ScVal(t.amount)];
}

/** A contract call operation. `auth` is the signed entry in enforcing mode, absent in recording mode. */
export function callOperation(contract: string, fn: string, args: xdr.ScVal[], auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation {
  return Operation.invokeContractFunction({ contract, function: fn, args, ...(auth ? { auth } : {}) });
}
