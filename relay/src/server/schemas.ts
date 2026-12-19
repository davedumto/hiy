/**
 * Request and response schemas of relay v1 (docs/relay-v1.md). `.strict()` so an unknown field is an
 * error, not silently ignored. The same files in docs/vectors/relay-v1/ are checked against these in
 * the tests, and against the Swift client's expectations in the iOS tests.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";
import { INT64_MAX } from "../usdc.js";

export const MAX_KEY_DATA_BYTES = 256;
const PUBLIC_KEY_BYTES = 65;

const lowerHex = (bytes: { min: number; max: number }) =>
  z.string().regex(new RegExp(`^(?:[0-9a-f]{2}){${bytes.min},${bytes.max}}$`), "must be lowercase hex");

/** Credential ids are at most 256 - 65 bytes: the account stores publicKey65 || credentialId. */
export const credentialId = lowerHex({ min: 1, max: MAX_KEY_DATA_BYTES - PUBLIC_KEY_BYTES });
export const publicKey = z.string().regex(/^04[0-9a-f]{128}$/, "must be a 65-byte uncompressed P-256 key in lowercase hex");
export const txHash = z.string().regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters");

/*
 * Refinements run even when the type check before them failed (zod 4), so each one tests the type
 * itself. A number where a string belongs must be a 400, never an exception.
 */
const isString = (v: unknown): v is string => typeof v === "string";

export const contractAddress = z.custom<string>((v) => isString(v) && StrKey.isValidContract(v), "must be a C... contract address");
export const accountAddress = z.custom<string>((v) => isString(v) && StrKey.isValidEd25519PublicKey(v), "must be a G... account address");
export const anyAddress = z.custom<string>(
  (v) => isString(v) && (StrKey.isValidContract(v) || StrKey.isValidEd25519PublicKey(v)),
  "must be a G... or C... address",
);

/** A positive integer string no larger than Int64.max. No sign, no leading zeros, no exponent. */
export const baseUnits = z.custom<string>(
  (v) => isString(v) && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= INT64_MAX,
  "must be a positive base-unit integer string no larger than 9223372036854775807",
);

export const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, "must be 1 to 128 characters of [A-Za-z0-9._:-], starting with a letter or digit");

const base64 = z.string().min(4).max(16_384).regex(/^[A-Za-z0-9+/]+={0,2}$/, "must be base64");
const ledger = z.number().int().min(0).max(0xffff_ffff);

export const predictRequest = z.object({ credentialId, publicKey }).strict();
export const predictResponse = z.object({ address: contractAddress }).strict();

export const deployRequest = z.object({ credentialId, publicKey, idempotencyKey: identifier }).strict();
export const deployResponse = z.object({ address: contractAddress, txHash: txHash.nullable() }).strict();

export const prepareRequest = z.object({ from: contractAddress, to: anyAddress, amount: baseUnits, idempotencyKey: identifier }).strict();
export const prepareResponse = z
  .object({ preparedId: identifier, authEntryXdr: base64, latestLedger: ledger, networkPassphrase: z.string().min(1) })
  .strict();

export const submitRequest = z.object({ preparedId: identifier, signedAuthEntryXdr: base64, signatureExpirationLedger: ledger }).strict();
export const transferState = z.enum(["prepared", "pending", "success", "failed", "rejected"]);
export const submitResponse = z.object({ txHash, status: z.enum(["success", "pending"]) }).strict();

export const failure = z.object({ code: z.string(), message: z.string(), cause: z.string().optional() }).strict();
export const statusResponse = z
  .object({ preparedId: identifier, status: transferState, txHash: txHash.nullable(), error: failure.optional() })
  .strict();

export const statusParams = z.object({ preparedId: identifier }).strict();

export const errorResponse = z.object({ error: failure }).strict();

export type PredictRequest = z.infer<typeof predictRequest>;
export type DeployRequest = z.infer<typeof deployRequest>;
export type PrepareRequest = z.infer<typeof prepareRequest>;
export type SubmitRequest = z.infer<typeof submitRequest>;
export type TransferState = z.infer<typeof transferState>;
