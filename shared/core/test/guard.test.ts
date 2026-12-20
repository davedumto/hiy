import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Address, xdr } from "@stellar/stellar-sdk/base";
import { IntentError, INT64_MAX, verifyEscrowEntry, verifyTransferEntry, type GuardedField } from "../src/index.ts";
import {
  CLAIM_ID, ESCROW, FRIEND, ME, OTHER_CONTRACT, STRANGER, USDC, addr, bytes, createInv, entryFor, i128, invocation, settleInv, transferEntry, transferInv, u64,
} from "./helpers.ts";

const intent = { from: ME, to: FRIEND, amount: 20_000_000n };
const refuses = (run: () => void, field: GuardedField): void => assert.throws(run, (e: unknown) => (e as { field?: string }).field === field && (e as Error).name === "GuardRejection");

describe("hiy guard: accepts exactly the transfer the person approved", () => {
  it("accepts a plain USDC transfer", () => verifyTransferEntry(transferEntry(), intent, USDC));
  it("accepts the largest amount", () => verifyTransferEntry(transferEntry(ME, FRIEND, INT64_MAX), { ...intent, amount: INT64_MAX }, USDC));
  it("accepts one base unit", () => verifyTransferEntry(transferEntry(ME, FRIEND, 1n), { ...intent, amount: 1n }, USDC));
});

describe("hiy guard: refuses anything else, naming the field", () => {
  it("wrong amount, more", () => refuses(() => verifyTransferEntry(transferEntry(ME, FRIEND, 20_000_001n), intent, USDC), "amount"));
  it("wrong amount, less", () => refuses(() => verifyTransferEntry(transferEntry(ME, FRIEND, 19_999_999n), intent, USDC), "amount"));
  it("wrong amount, ten times", () => refuses(() => verifyTransferEntry(transferEntry(ME, FRIEND, 200_000_000n), intent, USDC), "amount"));
  it("amount with a high word set (a number that only looks the same in the low word)", () => {
    const hi = new xdr.Int128Parts({ hi: 1n, lo: 20_000_000n });
    const entry = entryFor(ME, invocation(USDC, "transfer", [addr(ME), addr(FRIEND), xdr.ScVal.scvI128(hi)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "amount");
  });
  it("amount as another integer type", () => {
    const entry = entryFor(ME, invocation(USDC, "transfer", [addr(ME), addr(FRIEND), u64(20_000_000n)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "amount");
  });
  it("negative amount", () => refuses(() => verifyTransferEntry(transferEntry(ME, FRIEND, -20_000_000n), intent, USDC), "amount"));
  it("wrong recipient", () => refuses(() => verifyTransferEntry(transferEntry(ME, STRANGER), intent, USDC), "to"));
  it("recipient is not an address", () => {
    const entry = entryFor(ME, invocation(USDC, "transfer", [addr(ME), bytes(new Uint8Array(32)), i128(20_000_000n)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "to");
  });
  it("payer is not the person", () => {
    const entry = entryFor(ME, transferInv(STRANGER, FRIEND, 20_000_000n));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "from");
  });
  it("wrong contract (not the canonical USDC)", () => {
    const entry = entryFor(ME, transferInv(ME, FRIEND, 20_000_000n, OTHER_CONTRACT));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "contract");
  });
  it("wrong function", () => {
    const entry = entryFor(ME, invocation(USDC, "approve", [addr(ME), addr(FRIEND), i128(20_000_000n)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "function");
  });
  it("transfer_from is not transfer", () => {
    const entry = entryFor(ME, invocation(USDC, "transfer_from", [addr(ME), addr(FRIEND), i128(20_000_000n)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "function");
  });
  it("too many arguments", () => {
    const entry = entryFor(ME, invocation(USDC, "transfer", [addr(ME), addr(FRIEND), i128(20_000_000n), i128(1n)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "argumentCount");
  });
  it("too few arguments", () => {
    const entry = entryFor(ME, invocation(USDC, "transfer", [addr(ME), addr(FRIEND)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "argumentCount");
  });
  it("a sub-invocation hidden under the transfer", () => {
    const entry = entryFor(ME, transferInv(ME, FRIEND, 20_000_000n, USDC, [transferInv(ME, STRANGER, 1n)]));
    refuses(() => verifyTransferEntry(entry, intent, USDC), "subInvocations");
  });
  it("two sub-invocations", () => {
    const sub = transferInv(ME, STRANGER, 1n);
    refuses(() => verifyTransferEntry(entryFor(ME, transferInv(ME, FRIEND, 20_000_000n, USDC, [sub, sub])), intent, USDC), "subInvocations");
  });
  it("v1 credentials", () => refuses(() => verifyTransferEntry(entryFor(ME, transferInv(ME, FRIEND, 20_000_000n), "v1"), intent, USDC), "credentials"));
  it("source-account credentials", () => {
    const entry = new xdr.SorobanAuthorizationEntry({ rootInvocation: transferInv(ME, FRIEND, 20_000_000n), credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount() });
    refuses(() => verifyTransferEntry(entry, intent, USDC), "credentials");
  });
  it("credentials for someone else's account", () => refuses(() => verifyTransferEntry(entryFor(STRANGER, transferInv(ME, FRIEND, 20_000_000n)), intent, USDC), "credentialsAddress"));
  it("root is a contract creation, not a call", () => {
    const create = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractHostFn(
        new xdr.CreateContractArgs({
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: new Address(USDC).toScAddress(), salt: new Uint8Array(32) })),
          executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
        }),
      ),
      subInvocations: [],
    });
    refuses(() => verifyTransferEntry(entryFor(ME, create), intent, USDC), "rootFunction");
  });
});

describe("hiy guard: an intent that is not itself valid is not a mismatch", () => {
  for (const amount of [0n, -1n, INT64_MAX + 1n]) {
    it(`refuses to guard an amount of ${amount}`, () => assert.throws(() => verifyTransferEntry(transferEntry(ME, FRIEND, 1n), { ...intent, amount }, USDC), IntentError));
  }
});

const contracts = { escrow: ESCROW, usdc: USDC };
const create = { kind: "create" as const, from: ME, claimId: CLAIM_ID, recipient: null, amount: 20_000_000n };

describe("escrow guard: create", () => {
  it("accepts a create with no recipient", () => verifyEscrowEntry(entryFor(ME, createInv()), create, contracts));
  it("accepts a create for a known recipient", () => verifyEscrowEntry(entryFor(ME, createInv(ME, FRIEND)), { ...create, recipient: FRIEND }, contracts));
  it("refuses when no escrow is configured", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv()), create, { escrow: null, usdc: USDC }), "escrowContract"));
  it("refuses a recipient where the person chose none", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, STRANGER)), create, contracts), "recipient"));
  it("refuses none where the person chose a recipient", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, null)), { ...create, recipient: FRIEND }, contracts), "recipient"));
  it("refuses a different recipient", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, STRANGER)), { ...create, recipient: FRIEND }, contracts), "recipient"));
  it("refuses a recipient of another type", () => {
    const inv = invocation(ESCROW, "create_claim", [addr(ME), bytes(CLAIM_ID), u64(1n), i128(20_000_000n)], [transferInv(ME, ESCROW, 20_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "recipient");
  });
  it("refuses a wrong amount in the claim", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, null, 30_000_000n)), create, contracts), "amount"));
  it("refuses a funding transfer of a different amount", () => {
    const inv = createInv(ME, null, 20_000_000n, [transferInv(ME, ESCROW, 30_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "amount");
  });
  it("refuses a funding transfer to someone other than the escrow", () => {
    const inv = createInv(ME, null, 20_000_000n, [transferInv(ME, STRANGER, 20_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "to");
  });
  it("refuses a funding transfer on another token", () => {
    const inv = createInv(ME, null, 20_000_000n, [transferInv(ME, ESCROW, 20_000_000n, OTHER_CONTRACT)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "contract");
  });
  it("refuses no funding transfer", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, null, 20_000_000n, [])), create, contracts), "subInvocations"));
  it("refuses two sub-invocations", () => {
    const t = transferInv(ME, ESCROW, 20_000_000n);
    refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, null, 20_000_000n, [t, t])), create, contracts), "subInvocations");
  });
  it("refuses a funding transfer with a nested sub-invocation", () => {
    const nested = transferInv(ME, ESCROW, 20_000_000n, USDC, [transferInv(ME, STRANGER, 1n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, createInv(ME, null, 20_000_000n, [nested])), create, contracts), "subInvocations");
  });
  it("refuses a different claim id", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv()), { ...create, claimId: new Uint8Array(32) }, contracts), "claimID"));
  it("refuses a claim id that is not bytes", () => {
    const inv = invocation(ESCROW, "create_claim", [addr(ME), u64(1n), xdr.ScVal.scvVoid(), i128(20_000_000n)], [transferInv(ME, ESCROW, 20_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "claimID");
  });
  it("refuses another escrow contract", () => {
    const inv = invocation(OTHER_CONTRACT, "create_claim", [addr(ME), bytes(CLAIM_ID), xdr.ScVal.scvVoid(), i128(20_000_000n)], [transferInv(ME, ESCROW, 20_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "escrowContract");
  });
  it("refuses another function name", () => {
    const inv = invocation(ESCROW, "refund", [addr(ME), bytes(CLAIM_ID), xdr.ScVal.scvVoid(), i128(20_000_000n)], [transferInv(ME, ESCROW, 20_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "function");
  });
  it("refuses the wrong number of arguments", () => {
    const inv = invocation(ESCROW, "create_claim", [addr(ME), bytes(CLAIM_ID), xdr.ScVal.scvVoid()], [transferInv(ME, ESCROW, 20_000_000n)]);
    refuses(() => verifyEscrowEntry(entryFor(ME, inv), create, contracts), "argumentCount");
  });
  it("refuses a payer who is not the person", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(STRANGER)), create, contracts), "from"));
  it("refuses credentials for another account", () => refuses(() => verifyEscrowEntry(entryFor(STRANGER, createInv()), create, contracts), "credentialsAddress"));
  it("refuses v1 credentials", () => refuses(() => verifyEscrowEntry(entryFor(ME, createInv(), "v1"), create, contracts), "credentials"));
  it("refuses a claim id of the wrong length in the intent", () => assert.throws(() => verifyEscrowEntry(entryFor(ME, createInv()), { ...create, claimId: new Uint8Array(31) }, contracts), IntentError));
  it("refuses a zero amount in the intent", () => assert.throws(() => verifyEscrowEntry(entryFor(ME, createInv()), { ...create, amount: 0n }, contracts), IntentError));
});

describe("escrow guard: accept and decline", () => {
  for (const kind of ["accept", "decline"] as const) {
    const base = { kind, account: ME, claimId: CLAIM_ID };
    it(`accepts a plain ${kind}`, () => verifyEscrowEntry(entryFor(ME, settleInv(kind)), base, contracts));
    it(`${kind}: refuses a different claim id`, () => refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(kind)), { ...base, claimId: new Uint8Array(32) }, contracts), "claimID"));
    it(`${kind}: refuses another recipient`, () => refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(kind, STRANGER)), base, contracts), "recipient"));
    it(`${kind}: refuses an attestation in a user-signed call`, () => refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(kind, ME, bytes(new Uint8Array(64)))), base, contracts), "attestation"));
    it(`${kind}: refuses a non-zero valid_until`, () => refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(kind, ME, xdr.ScVal.scvVoid(), u64(1766000000n))), base, contracts), "validUntil"));
    it(`${kind}: refuses a valid_until of another type`, () => refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(kind, ME, xdr.ScVal.scvVoid(), i128(0n))), base, contracts), "validUntil"));
    it(`${kind}: refuses a sub-invocation`, () => refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(kind, ME, xdr.ScVal.scvVoid(), u64(0n), [transferInv(ME, STRANGER, 1n)])), base, contracts), "subInvocations"));
    it(`${kind}: refuses the other function`, () => {
      const other = kind === "accept" ? "decline" : "accept";
      refuses(() => verifyEscrowEntry(entryFor(ME, settleInv(other)), base, contracts), "function");
    });
  }
});
