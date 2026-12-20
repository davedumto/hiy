/** Builders for authorization entries, so guard tests can change one thing at a time. */
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { fromHex } from "../src/bytes.ts";

export const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const ESCROW = "CCM3EVGB5DITF7JNCCWOPG3IWUDAI3EMQAFHGCKQVWPVTVPYS74AITZE";
export const ME = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR";
export const FRIEND = "CB4UNLHRC7UJQRE3GJNVPLTOQ6HUOQR5Z2LWP62CJFYA2FK2OHMKXIBH";
export const STRANGER = "CBXSHZL32ENGE23TINETVXVTPMBR4JM7GNWMCP2MQMWMCQEB2VJLJKAU";
export const OTHER_CONTRACT = "CDY3E2YEVW7FQ5N4KHKRJOF57OBJMRYUJ2EWQJ4NYOTBUEGPE437NRHY";
export const CLAIM_ID = fromHex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f");

export const addr = (a: string): xdr.ScVal => new Address(a).toScVal();
export const i128 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "i128" });
export const u64 = (n: bigint): xdr.ScVal => nativeToScVal(n, { type: "u64" });
export const bytes = (b: Uint8Array): xdr.ScVal => xdr.ScVal.scvBytes(b);

export function invocation(contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });
}

export function entryFor(account: string, root: xdr.SorobanAuthorizedInvocation, version: "v1" | "v2" = "v2"): xdr.SorobanAuthorizationEntry {
  const creds = new xdr.SorobanAddressCredentials({
    address: new Address(account).toScAddress(),
    nonce: 12345n,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    rootInvocation: root,
    credentials: version === "v2" ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(creds) : xdr.SorobanCredentials.sorobanCredentialsAddress(creds),
  });
}

export const transferInv = (from: string, to: string, amount: bigint, contract = USDC, subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  invocation(contract, "transfer", [addr(from), addr(to), i128(amount)], subs);

export const transferEntry = (from = ME, to = FRIEND, amount = 20_000_000n) => entryFor(from, transferInv(from, to, amount));

export const createInv = (from = ME, recipient: string | null = null, amount = 20_000_000n, subs?: xdr.SorobanAuthorizedInvocation[]) =>
  invocation(ESCROW, "create_claim", [addr(from), bytes(CLAIM_ID), recipient === null ? xdr.ScVal.scvVoid() : addr(recipient), i128(amount)], subs ?? [transferInv(from, ESCROW, amount)]);

export const settleInv = (fn: "accept" | "decline", account = ME, attestation: xdr.ScVal = xdr.ScVal.scvVoid(), validUntil: xdr.ScVal = u64(0n), subs: xdr.SorobanAuthorizedInvocation[] = []) =>
  invocation(ESCROW, fn, [bytes(CLAIM_ID), addr(account), attestation, validUntil], subs);

/** ASN.1 DER for an ECDSA signature from r || s, the way an authenticator returns it. */
export function rsToDer(rs: Uint8Array): Uint8Array {
  const int = (b: Uint8Array): number[] => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const body = [...b.subarray(i)];
    if (body[0]! & 0x80) body.unshift(0);
    return [0x02, body.length, ...body];
  };
  const r = int(rs.subarray(0, 32));
  const s = int(rs.subarray(32));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}
