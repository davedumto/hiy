/**
 * No blind signing (D-022). The relay builds the transaction, so the browser must not trust the authorization entry it
 * gets back: before the passkey signs, the entry has to say exactly what the person approved, and nothing else.
 * Port of InvocationGuard.swift and EscrowInvocationGuard.swift; the same fields, the same order of checks.
 *
 *   hiy      v2 credentials for the person's own account; root = USDC.transfer(from, to, amount); no sub-invocations
 *   create   escrow.create_claim(from, claimId, recipient | void, amount) with exactly one sub-invocation,
 *            USDC.transfer(from, escrow, amount), which has none of its own
 *   accept / decline   escrow.accept | decline(claimId, account, void, 0 u64); no sub-invocations
 *
 * Anything else throws a `GuardRejection` naming the field. The guard reads the entry itself, because the entry is the
 * only thing the signature authorizes.
 */
import { Address, xdr } from "@stellar/stellar-sdk/base";
import { equalBytes, toHex } from "./bytes.ts";
import { INT64_MAX } from "./usdc.ts";

export type GuardedField =
  | "credentials"
  | "credentialsAddress"
  | "rootFunction"
  | "contract"
  | "function"
  | "argumentCount"
  | "from"
  | "to"
  | "amount"
  | "subInvocations"
  | "escrowContract"
  | "claimID"
  | "recipient"
  | "attestation"
  | "validUntil";

/** A typed refusal that names the offending field. Messages contain only public data. */
export class GuardRejection extends Error {
  readonly field: GuardedField;
  readonly detail: string;
  constructor(field: GuardedField, detail: string) {
    super(`InvocationGuard rejected ${field}: ${detail}`);
    this.name = "GuardRejection";
    this.field = field;
    this.detail = detail;
  }
}

/** An intent that is not itself valid (zero amount, bad claim id). Not a mismatch: nothing was compared. */
export class IntentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntentError";
  }
}

export interface TransferIntent {
  from: string;
  to: string;
  /** Base units, 1 ..= Int64 max. */
  amount: bigint;
}

export type EscrowIntent =
  | { kind: "create"; from: string; claimId: Uint8Array; recipient: string | null; amount: bigint }
  | { kind: "accept"; account: string; claimId: Uint8Array }
  | { kind: "decline"; account: string; claimId: Uint8Array };

export const TRANSFER_FUNCTION = "transfer";
export const CREATE_FUNCTION = "create_claim";
export const ACCEPT_FUNCTION = "accept";
export const DECLINE_FUNCTION = "decline";
export const CLAIM_ID_BYTES = 32;

const reject = (field: GuardedField, detail: string): GuardRejection => new GuardRejection(field, detail);

function checkAmount(amount: bigint): void {
  if (typeof amount !== "bigint" || amount <= 0n || amount > INT64_MAX) throw new IntentError("the amount must be between 1 base unit and Int64 max");
}

function checkClaimId(claimId: Uint8Array): void {
  if (claimId.length !== CLAIM_ID_BYTES) throw new IntentError(`a claim id is ${CLAIM_ID_BYTES} bytes`);
}

/** Throws `IntentError` for an escrow intent that is not itself valid. */
export function validateEscrowIntent(intent: EscrowIntent): void {
  checkClaimId(intent.claimId);
  if (intent.kind === "create") checkAmount(intent.amount);
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared checks (GuardChecks.swift)

function describe(address: xdr.ScAddress): string {
  try {
    return Address.fromScAddress(address).toString();
  } catch {
    return "an unsupported address type";
  }
}

/** Compared as XDR bytes, so the two addresses must agree on type and payload. */
function sameAddress(actual: xdr.ScAddress, expected: string): boolean {
  return equalBytes(actual.toXDR(), new Address(expected).toScAddress().toXDR());
}

function requireAddress(field: GuardedField, actual: xdr.ScAddress, expected: string, label: string): void {
  if (!sameAddress(actual, expected)) throw reject(field, `expected ${label} ${expected}, found ${describe(actual)}`);
}

function requireAddressArgument(field: GuardedField, argument: xdr.ScVal, expected: string): void {
  if (argument.type !== "scvAddress") throw reject(field, `expected an address argument, found ${argument.type}`);
  requireAddress(field, argument.address, expected, "address");
}

/** The amount must be an i128 holding exactly the intended base units: hi 0 and lo the amount. */
function requireAmountArgument(argument: xdr.ScVal, expected: bigint): void {
  if (argument.type !== "scvI128") throw reject("amount", `expected an i128 argument, found ${argument.type}`);
  const { hi, lo } = argument.i128;
  if (BigInt(hi) !== 0n || BigInt(lo) !== expected) throw reject("amount", `expected ${expected} base units, found i128 hi=${hi} lo=${lo}`);
}

function requireV2Credentials(entry: xdr.SorobanAuthorizationEntry, account: string): void {
  const c = entry.credentials;
  if (c.type !== "sorobanCredentialsAddressV2") throw reject("credentials", `expected addressV2 credentials, found ${c.type}`);
  requireAddress("credentialsAddress", c.addressV2.address, account, "the user's account");
}

function requireContractCall(invocation: xdr.SorobanAuthorizedInvocation, field: GuardedField, detail: string): xdr.InvokeContractArgs {
  const fn = invocation.function;
  if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") throw reject(field, detail);
  return fn.contractFn;
}

function requireFunctionName(call: xdr.InvokeContractArgs, expected: string): void {
  // A Soroban function name is a Symbol (letters, digits, underscore), so its text form is the whole name.
  const found = String(call.functionName);
  if (found !== expected) throw reject("function", `expected "${expected}", found "${found}"`);
}

function requireArgumentCount(call: xdr.InvokeContractArgs, expected: number, fn: string): void {
  if (call.args.length !== expected) throw reject("argumentCount", `${fn} takes ${expected} arguments, found ${call.args.length}`);
}

/** `usdc.transfer(from, to, amount)` and nothing else: the contract, the name, three arguments. */
function requireTransfer(call: xdr.InvokeContractArgs, usdc: string, from: string, to: string, amount: bigint): void {
  requireAddress("contract", call.contractAddress, usdc, "the canonical USDC contract");
  requireFunctionName(call, TRANSFER_FUNCTION);
  requireArgumentCount(call, 3, "transfer");
  requireAddressArgument("from", call.args[0]!, from);
  requireAddressArgument("to", call.args[1]!, to);
  requireAmountArgument(call.args[2]!, amount);
}

function requireNoSubInvocations(invocation: xdr.SorobanAuthorizedInvocation): void {
  if (invocation.subInvocations.length !== 0) throw reject("subInvocations", `expected none, found ${invocation.subInvocations.length}`);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hiys

/** Verifies that `entry` is exactly "this account pays `intent.to` `intent.amount` of the canonical USDC". */
export function verifyTransferEntry(entry: xdr.SorobanAuthorizationEntry, intent: TransferIntent, usdcContract: string): void {
  checkAmount(intent.amount);
  requireV2Credentials(entry, intent.from);
  const call = requireContractCall(entry.rootInvocation, "rootFunction", "the root invocation is not a contract function call");
  requireTransfer(call, usdcContract, intent.from, intent.to, intent.amount);
  requireNoSubInvocations(entry.rootInvocation);
}

// ---------------------------------------------------------------------------------------------------------------------
// Hiyves (escrow)

function bytesOf(argument: xdr.ScVal, field: GuardedField): Uint8Array {
  if (argument.type !== "scvBytes") throw reject(field, `expected a bytes argument, found ${argument.type}`);
  return Uint8Array.from(argument.bytes.value);
}

function requireClaimId(argument: xdr.ScVal, expected: Uint8Array): void {
  const bytes = bytesOf(argument, "claimID");
  if (!equalBytes(bytes, expected)) throw reject("claimID", `expected claim id ${toHex(expected)}, found ${toHex(bytes)}`);
}

/** `Option<Address>`: none is void, some is the address itself. A mismatch either way changes who can claim. */
function requireRecipient(argument: xdr.ScVal, expected: string | null): void {
  if (argument.type === "scvVoid") {
    if (expected !== null) throw reject("recipient", `expected recipient ${expected}, found none`);
    return;
  }
  if (argument.type === "scvAddress") {
    if (expected === null) throw reject("recipient", "expected no recipient (claimed by phone), found an address");
    requireAddressArgument("recipient", argument, expected);
    return;
  }
  throw reject("recipient", `expected an address or void, found ${argument.type}`);
}

function requireFundingTransfer(subs: xdr.SorobanAuthorizedInvocation[], from: string, amount: bigint, escrow: string, usdc: string): void {
  if (subs.length !== 1) throw reject("subInvocations", `expected exactly 1 (the USDC transfer into the escrow), found ${subs.length}`);
  const funding = subs[0]!;
  if (funding.function.type !== "sorobanAuthorizedFunctionTypeContractFn") throw reject("subInvocations", "the sub-invocation is not a contract function call");
  requireTransfer(funding.function.contractFn, usdc, from, escrow, amount);
  if (funding.subInvocations.length !== 0) {
    throw reject("subInvocations", `the USDC transfer has ${funding.subInvocations.length} nested sub-invocations, expected none`);
  }
}

function requireSettlement(call: xdr.InvokeContractArgs, name: string, account: string, claimId: Uint8Array, entry: xdr.SorobanAuthorizationEntry): void {
  requireFunctionName(call, name);
  requireArgumentCount(call, 4, name);
  requireClaimId(call.args[0]!, claimId);
  requireAddressArgument("recipient", call.args[1]!, account);
  const attestation = call.args[2]!;
  if (attestation.type !== "scvVoid") throw reject("attestation", `expected void (no attestation in a user-signed call), found ${attestation.type}`);
  const validUntil = call.args[3]!;
  if (validUntil.type !== "scvU64") throw reject("validUntil", `expected a u64 argument, found ${validUntil.type}`);
  if (BigInt(validUntil.u64) !== 0n) throw reject("validUntil", `expected 0, found ${validUntil.u64}`);
  requireNoSubInvocations(entry.rootInvocation);
}

/** Verifies an escrow entry against what the person approved. `escrowContract` null means none is configured: refuse. */
export function verifyEscrowEntry(
  entry: xdr.SorobanAuthorizationEntry,
  intent: EscrowIntent,
  contracts: { escrow: string | null; usdc: string },
): void {
  if (contracts.escrow === null) throw reject("escrowContract", "no escrow contract is configured for this network");
  validateEscrowIntent(intent);
  const account = intent.kind === "create" ? intent.from : intent.account;
  requireV2Credentials(entry, account);
  const call = requireContractCall(entry.rootInvocation, "rootFunction", "the root invocation is not a contract function call");
  requireAddress("escrowContract", call.contractAddress, contracts.escrow, "the escrow contract");

  switch (intent.kind) {
    case "create":
      requireFunctionName(call, CREATE_FUNCTION);
      requireArgumentCount(call, 4, CREATE_FUNCTION);
      requireAddressArgument("from", call.args[0]!, intent.from);
      requireClaimId(call.args[1]!, intent.claimId);
      requireRecipient(call.args[2]!, intent.recipient);
      requireAmountArgument(call.args[3]!, intent.amount);
      requireFundingTransfer(entry.rootInvocation.subInvocations, intent.from, intent.amount, contracts.escrow, contracts.usdc);
      return;
    case "accept":
      requireSettlement(call, ACCEPT_FUNCTION, intent.account, intent.claimId, entry);
      return;
    case "decline":
      requireSettlement(call, DECLINE_FUNCTION, intent.account, intent.claimId, entry);
      return;
  }
}
