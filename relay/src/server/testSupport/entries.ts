/** Test-only: realistic authorization entries, built with the same XDR types the RPC returns. */
import { Address, xdr } from "@stellar/stellar-sdk";
import { transferArgs, type TransferParams } from "../transfer.js";

export interface EntryOptions {
  transfer: TransferParams;
  /** The contract the entry authorizes a call on. */
  contract: string;
  fn?: string;
  nonce?: bigint;
  expiration?: number;
  version?: "v1" | "v2";
  /** The address in the credentials. Defaults to `transfer.from`. */
  credentialsAddress?: string;
  args?: xdr.ScVal[];
  subInvocations?: xdr.SorobanAuthorizedInvocation[];
  signature?: xdr.ScVal;
}

export function invocation(contract: string, fn: string, args: xdr.ScVal[], subInvocations: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: Address.fromString(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations,
  });
}

export function buildEntry(o: EntryOptions): xdr.SorobanAuthorizationEntry {
  const credentials = new xdr.SorobanAddressCredentials({
    address: Address.fromString(o.credentialsAddress ?? o.transfer.from).toScAddress(),
    nonce: xdr.Int64.fromString((o.nonce ?? 1234567890123n).toString()),
    signatureExpirationLedger: o.expiration ?? 0,
    signature: o.signature ?? xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials:
      (o.version ?? "v2") === "v2"
        ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials)
        : xdr.SorobanCredentials.sorobanCredentialsAddress(credentials),
    rootInvocation: invocation(o.contract, o.fn ?? "transfer", o.args ?? transferArgs(o.transfer), o.subInvocations ?? []),
  });
}
