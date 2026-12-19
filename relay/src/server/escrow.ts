/**
 * The escrow contract as the relay sees it: the calls it builds (D-041) and the attestation it signs (D-039).
 * The attestation message is byte-exact with `contracts/escrow` (see its README and
 * `docs/vectors/escrow-attestation.json`, which the tests check against).
 */
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { callOperation, i128ScVal } from "./transfer.js";

/** One contract invocation: what the relay simulates, and what an authorization entry must contain. */
export interface CallSpec {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
  /** Names used in policy error messages only. */
  label?: string;
  argNames?: string[];
}

export const callOp = (call: CallSpec, auth?: xdr.SorobanAuthorizationEntry[]): xdr.Operation =>
  callOperation(call.contract, call.fn, call.args, auth);

export const CREATE_CLAIM = "create_claim";
export const ACCEPT = "accept";
export const DECLINE = "decline";
export const REFUND = "refund";
export const GET_CLAIM = "get_claim";
/** Functions of the escrow the relay will ever invoke (policy). */
export const ESCROW_FUNCTIONS: readonly string[] = [CREATE_CLAIM, ACCEPT, DECLINE, REFUND, GET_CLAIM];

/** Error numbers of `contracts/escrow` (its README). */
export const ESCROW_ERROR = {
  InvalidAmount: 1,
  ClaimExists: 2,
  NoSuchClaim: 3,
  NotOpen: 4,
  Expired: 5,
  NotExpired: 6,
  WrongRecipient: 7,
  AttestationRequired: 8,
  AttestationExpired: 9,
  InvalidAddress: 10,
} as const;

export const CLAIM_ID_BYTES = 32;
export const ATTESTATION_BYTES = 64;
/** An attestation is good for 10 minutes, and never past the claim's own expiry. */
export const ATTESTATION_VALIDITY_SECONDS = 600;

export type AttestOp = "accept" | "decline";
const OP_BYTE: Record<AttestOp, number> = { accept: 0x01, decline: 0x02 };
const DOMAIN = Buffer.from("hiy-escrow-v1", "ascii");

const bytesScVal = (hex: string, length: number): xdr.ScVal => {
  const b = Buffer.from(hex, "hex");
  if (b.length !== length) throw new Error(`expected ${length} bytes, got ${b.length}`);
  return xdr.ScVal.scvBytes(b);
};

export const claimIdScVal = (claimIdHex: string): xdr.ScVal => bytesScVal(claimIdHex, CLAIM_ID_BYTES);
/** Soroban `Option<Address>`: None is void, Some(x) is x itself. */
export const optionalAddressScVal = (address: string | null): xdr.ScVal => (address === null ? xdr.ScVal.scvVoid() : Address.fromString(address).toScVal());
/** Soroban `Option<BytesN<64>>`. */
export const optionalAttestationScVal = (attestationHex: string | null): xdr.ScVal =>
  attestationHex === null ? xdr.ScVal.scvVoid() : bytesScVal(attestationHex, ATTESTATION_BYTES);
export const u64ScVal = (n: bigint | number): xdr.ScVal => nativeToScVal(BigInt(n), { type: "u64" });

export interface CreateClaimParams {
  escrow: string;
  sender: string;
  claimId: string;
  recipient: string | null;
  amount: bigint;
}

export const createClaimCall = (p: CreateClaimParams): CallSpec => ({
  contract: p.escrow,
  fn: CREATE_CLAIM,
  args: [Address.fromString(p.sender).toScVal(), claimIdScVal(p.claimId), optionalAddressScVal(p.recipient), i128ScVal(p.amount)],
  label: "the escrow",
  argNames: ["sender", "claimId", "recipient", "amount"],
});

export interface SettleClaimParams {
  escrow: string;
  claimId: string;
  recipient: string;
  /** Null for the call the user signs (known recipient). */
  attestation: string | null;
  validUntil: number | bigint;
}

const settleCall = (fn: typeof ACCEPT | typeof DECLINE, p: SettleClaimParams): CallSpec => ({
  contract: p.escrow,
  fn,
  args: [claimIdScVal(p.claimId), Address.fromString(p.recipient).toScVal(), optionalAttestationScVal(p.attestation), u64ScVal(p.validUntil)],
  label: "the escrow",
  argNames: ["claimId", "recipient", "attestation", "validUntil"],
});

export const acceptCall = (p: SettleClaimParams): CallSpec => settleCall(ACCEPT, p);
export const declineCall = (p: SettleClaimParams): CallSpec => settleCall(DECLINE, p);
export const settleCallFor = (op: AttestOp, p: SettleClaimParams): CallSpec => (op === "accept" ? acceptCall(p) : declineCall(p));

export const refundCall = (escrow: string, claimId: string): CallSpec => ({ contract: escrow, fn: REFUND, args: [claimIdScVal(claimId)] });
export const getClaimCall = (escrow: string, claimId: string): CallSpec => ({ contract: escrow, fn: GET_CLAIM, args: [claimIdScVal(claimId)] });

// --- attestation ------------------------------------------------------------

export interface AttestationInput {
  op: AttestOp;
  escrow: string;
  claimId: string;
  recipient: string;
  validUntil: number | bigint;
}

/** sha256("hiy-escrow-v1" || op || escrow strkey || claim id || recipient strkey || valid_until (u64, big endian)). */
export function attestationDigest(i: AttestationInput): Buffer {
  const validUntil = Buffer.alloc(8);
  validUntil.writeBigUInt64BE(BigInt(i.validUntil));
  const escrow = Buffer.from(i.escrow, "ascii");
  const recipient = Buffer.from(i.recipient, "ascii");
  if (escrow.length !== 56 || recipient.length !== 56) throw new Error("addresses must be 56-character strkeys");
  const claimId = Buffer.from(i.claimId, "hex");
  if (claimId.length !== CLAIM_ID_BYTES) throw new Error("claimId must be 32 bytes");
  return createHash("sha256").update(Buffer.concat([DOMAIN, Buffer.from([OP_BYTE[i.op]]), escrow, claimId, recipient, validUntil])).digest();
}

/** An attestation: the signature (hex, 64 bytes) over the digest, and the time it is good until. */
export interface Attestation {
  attestation: string;
  validUntil: number;
  op: AttestOp;
}

/** Signs attestations with the attester key (a Stellar ed25519 keypair kept in the relay's local config, never logged). */
export class Attester {
  constructor(private readonly key: Keypair) {}

  get publicKeyHex(): string {
    return Buffer.from(this.key.rawPublicKey()).toString("hex");
  }

  sign(i: AttestationInput): Attestation {
    const signature = this.key.sign(attestationDigest(i));
    return { attestation: Buffer.from(signature).toString("hex"), validUntil: Number(i.validUntil), op: i.op };
  }
}

/** The latest time an attestation issued at `nowSeconds` for a claim expiring at `expiresAt` may be used. */
export const attestationValidUntil = (nowSeconds: number, expiresAt: number): number => Math.min(nowSeconds + ATTESTATION_VALIDITY_SECONDS, expiresAt);
