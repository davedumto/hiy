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

export const credentialParams = z.object({ credentialId }).strict();
export const addressParams = z.object({ address: contractAddress }).strict();
/** A balance as the relay read it: base units as text, and when (ms). */
export const balanceView = z.object({ address: contractAddress, balance: z.string().regex(/^[0-9]{1,30}$/), readAt: z.number().int().min(0) }).strict();
export const walletDescriptor = z.object({ address: contractAddress, credentialId, publicKey }).strict();
export const predictRequest = z.object({ credentialId, publicKey }).strict();
export const predictResponse = z.object({ address: contractAddress }).strict();

export const deployRequest = z.object({ credentialId, publicKey, idempotencyKey: identifier }).strict();
export const deployResponse = z.object({ address: contractAddress, txHash: txHash.nullable() }).strict();

/** A note on a hiy or an ask: 1 to 280 characters, no control characters (P3). */
export const noteText = z
  .string()
  .min(1)
  .max(280)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v) && v.trim().length > 0, "must be text without control characters");
/** 128 random bits as lower-case hex: an ask's id. */
export const askIdText = lowerHex({ min: 16, max: 16 });
export const voiceIdText = lowerHex({ min: 16, max: 16 });
export const hiyveIdText = lowerHex({ min: 16, max: 16 });
export const billIdText = lowerHex({ min: 16, max: 16 });
export const prepareRequest = z
  .object({ from: contractAddress, to: anyAddress, amount: baseUnits, idempotencyKey: identifier, reason: noteText.optional(), askId: askIdText.optional(), voiceId: voiceIdText.optional(), billId: billIdText.optional() })
  .strict();
export const prepareResponse = z
  .object({ preparedId: identifier, authEntryXdr: base64, latestLedger: ledger, networkPassphrase: z.string().min(1) })
  .strict();

export const submitRequest = z.object({ preparedId: identifier, signedAuthEntryXdr: base64, signatureExpirationLedger: ledger }).strict();
export const hiyState = z.enum(["prepared", "pending", "success", "failed", "rejected"]);
export const submitResponse = z.object({ txHash, status: z.enum(["success", "pending"]) }).strict();

export const failure = z.object({ code: z.string(), message: z.string(), cause: z.string().optional() }).strict();
export const statusResponse = z
  .object({ preparedId: identifier, status: hiyState, txHash: txHash.nullable(), error: failure.optional() })
  .strict();

export const statusParams = z.object({ preparedId: identifier }).strict();

export const errorResponse = z.object({ error: failure }).strict();

export type PredictRequest = z.infer<typeof predictRequest>;
export type DeployRequest = z.infer<typeof deployRequest>;
/** A direct hiy as the relay lists it for the wallet on either side (D-063). */
export const directHiyView = z
  .object({
    preparedId: identifier, idempotencyKey: identifier, from: contractAddress, to: anyAddress, amount: z.string(), reason: z.string(),
    state: z.enum(["pending", "success"]), txHash: txHash.nullable(), createdAt: z.number().int().min(0), askId: askIdText.nullable(),
    voice: z.object({ id: voiceIdText, durationMs: z.number().int().min(0) }).strict().nullable(),
  })
  .strict();
export const directHiysResponse = z.object({ hiys: z.array(directHiyView) }).strict();
export const directHiysQuery = z.object({ account: contractAddress }).strict();
export type DirectHiyView = z.infer<typeof directHiyView>;

export type PrepareRequest = z.infer<typeof prepareRequest>;
export type SubmitRequest = z.infer<typeof submitRequest>;
export type HiyState = z.infer<typeof hiyState>;

// --- claims (docs/relay-v2-claims.md) -------------------------------------------------------------------------

export const claimId = lowerHex({ min: 32, max: 32 });
export const attestationHex = lowerHex({ min: 64, max: 64 });
/** E.164: a plus, a non-zero country digit, 7 to 14 more digits. */
export const phoneNumber = z.string().regex(/^\+[1-9][0-9]{7,14}$/, "must be an E.164 phone number such as +2348012345678");
/** The payment's required reason: 1 to 140 characters, no control characters. */
export const reason = z
  .string()
  .min(1)
  .max(140)
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v) && v.trim().length > 0, "must be text without control characters");
const unixSeconds = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const claimPrepareBase = { account: contractAddress, claimId, idempotencyKey: identifier };
export const claimPrepareRequest = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("create"), ...claimPrepareBase, amount: baseUnits, recipient: anyAddress.optional(), phone: phoneNumber.optional(), reason }).strict(),
    z.object({ kind: z.literal("accept"), ...claimPrepareBase }).strict(),
    z.object({ kind: z.literal("decline"), ...claimPrepareBase }).strict(),
  ])
  .superRefine((req, ctx) => {
    if (req.kind !== "create") return;
    if ((req.recipient === undefined) === (req.phone === undefined)) {
      ctx.addIssue({ code: "custom", message: "give either recipient (already on Hiy) or phone (not yet on Hiy), not both and not neither", path: ["recipient"] });
    }
    if (req.recipient !== undefined && req.recipient === req.account) {
      ctx.addIssue({ code: "custom", message: "a hiy to your own account is not allowed", path: ["recipient"] });
    }
  });

export const attestedAcceptRequest = z
  .object({ claimId, recipient: contractAddress, op: z.enum(["accept", "decline"]), attestation: attestationHex, validUntil: unixSeconds, idempotencyKey: identifier })
  .strict();
export const refundRequest = z.object({ claimId, idempotencyKey: identifier }).strict();
export const acceptCallResponse = z.object({ txHash, status: z.enum(["success", "pending"]) }).strict();

export const phoneStartRequest = z.object({ claimId, phone: phoneNumber }).strict();
export const phoneStartResponse = z.object({ status: z.literal("sent") }).strict();
export const phoneVerifyRequest = z
  .object({ claimId, phone: phoneNumber, code: z.string().regex(/^[0-9]{6}$/, "must be the 6 digit code"), recipient: contractAddress, op: z.enum(["accept", "decline"]) })
  .strict();
export const phoneVerifyResponse = z.object({ attestation: attestationHex, validUntil: unixSeconds, op: z.enum(["accept", "decline"]) }).strict();

export const claimState = z.enum(["open", "accepted", "declined", "refunded"]);
export const claimView = z
  .object({
    claimId, sender: contractAddress, recipient: anyAddress.nullable(), recipientIsPhone: z.boolean(), amount: z.string(), reason: z.string(),
    createdAt: unixSeconds, expiresAt: unixSeconds, state: claimState, createTxHash: txHash.nullable(), settleTxHash: txHash.nullable(),
  })
  .strict();
export const claimsResponse = z.object({ claims: z.array(claimView) }).strict();
export const claimsQuery = z.object({ account: contractAddress }).strict();
export const claimParams = z.object({ claimId }).strict();

export type ClaimPrepareRequest = z.infer<typeof claimPrepareRequest>;
export type AttestedAcceptRequest = z.infer<typeof attestedAcceptRequest>;
export type RefundRequest = z.infer<typeof refundRequest>;
export type PhoneStartRequest = z.infer<typeof phoneStartRequest>;
export type PhoneVerifyRequest = z.infer<typeof phoneVerifyRequest>;
export type ClaimView = z.infer<typeof claimView>;

// --- tags, the faucet and signed requests (D-064) -----------------------------------------------------------

const assertion = z
  .object({ authenticatorData: base64, clientDataJson: base64, signature: base64 })
  .strict();
/** The fields every signed request carries (src/server/signedRequest.ts). */
const signedFields = {
  address: contractAddress,
  publicKey,
  credentialId,
  nonce: identifier,
  expiresAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  assertion,
};
export const tagWriteRequest = z.object({ tag: z.string().min(1).max(22), ...signedFields }).strict();
export const tagView = z.object({ tag: z.string(), address: contractAddress }).strict();
export const tagParams = z.object({ tag: z.string().min(1).max(22) }).strict();
export const tagOfQuery = z.object({ address: contractAddress }).strict();
export const tagOfResponse = z.object({ tag: z.string().nullable() }).strict();
export const faucetRequest = z.object({ account: contractAddress }).strict();
export const faucetResponse = z.object({ amount: z.string(), txHash }).strict();
export type TagWriteRequest = z.infer<typeof tagWriteRequest>;

// --- sessions and asks (D-077, D-078) --------------------------------------------------------------------------

export const sessionRequest = z.object({ ...signedFields }).strict();
export const sessionView = z.object({ token: lowerHex({ min: 32, max: 32 }), expiresAt: z.number().int().min(0) }).strict();
export const askState = z.enum(["open", "paid", "declined", "cancelled"]);
export const askCreateRequest = z
  .object({ to: contractAddress, amount: baseUnits, reason: noteText.optional(), idempotencyKey: identifier })
  .strict();
export const askView = z
  .object({
    id: askIdText, asker: contractAddress, payer: contractAddress, amount: z.string(), reason: z.string(), state: askState,
    createdAt: z.number().int().min(0), updatedAt: z.number().int().min(0), paidTxHash: txHash.nullable(),
  })
  .strict();
export const asksQuery = z.object({ since: z.coerce.number().int().min(0).optional() }).strict();
export const asksResponse = z.object({ asks: z.array(askView) }).strict();
// --- hiyves and bills (D-091) ----------------------------------------------------------------------------------

const hiyveName = z.string().trim().min(1).max(40).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "must be text without control characters");
export const hiyveCreateRequest = z
  .object({ name: hiyveName.optional(), members: z.array(contractAddress).min(1).max(11), idempotencyKey: identifier })
  .strict();
export const hiyveView = z
  .object({
    id: hiyveIdText, name: z.string(), creator: contractAddress, createdAt: z.number().int().min(0),
    members: z.array(z.object({ address: contractAddress, joinedAt: z.number().int().min(0) }).strict()),
  })
  .strict();
export const hiyvesResponse = z.object({ hiyves: z.array(hiyveView) }).strict();
export const hiyveParams = z.object({ hiyveId: hiyveIdText }).strict();
export const billCreateRequest = z
  .object({
    title: hiyveName, total: baseUnits, idempotencyKey: identifier,
    /** The members who owe a share. Default: everyone else in the hiyve. */
    owing: z.array(contractAddress).min(1).max(11).optional(),
    /** Whether the person who paid carries a share too. Default: yes. */
    includeMe: z.boolean().optional(),
  })
  .strict();
export const billState = z.enum(["open", "settled"]);
export const shareState = z.enum(["unpaid", "paid"]);
export const billView = z
  .object({
    id: billIdText, hiyveId: hiyveIdText, creator: contractAddress, title: z.string(), total: z.string(), state: billState,
    createdAt: z.number().int().min(0), settledAt: z.number().int().min(0).nullable(),
    shares: z.array(z.object({ address: contractAddress, amount: z.string(), state: shareState, paidTxHash: txHash.nullable() }).strict()),
  })
  .strict();
export const billsResponse = z.object({ bills: z.array(billView) }).strict();
export type HiyveView = z.infer<typeof hiyveView>;
export type HiyveCreateRequest = z.infer<typeof hiyveCreateRequest>;
export type BillView = z.infer<typeof billView>;
export type BillCreateRequest = z.infer<typeof billCreateRequest>;

export const voiceUploadQuery = z.object({ to: contractAddress }).strict();
export const avatarView = z.object({ updatedAt: z.number().int().min(0), size: z.number().int().min(1) }).strict();
export const voiceParams = z.object({ voiceId: voiceIdText }).strict();
export const voiceView = z.object({ id: voiceIdText, durationMs: z.number().int().min(0), size: z.number().int().min(1) }).strict();
export const askParams = z.object({ askId: askIdText }).strict();
export type AskView = z.infer<typeof askView>;
export type AskCreateRequest = z.infer<typeof askCreateRequest>;
