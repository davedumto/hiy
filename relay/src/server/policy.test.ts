import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xdr } from "@stellar/stellar-sdk";
import { ApiError } from "./errors.js";
import { Policy } from "./policy.js";
import { transferArgs } from "./transfer.js";
import { buildEntry } from "./testSupport/entries.js";
import { accountAddress, contractAddress } from "./testSupport/fakeChain.js";
import { fixture } from "./testSupport/fixtures.js";
import { entryFromBase64 } from "../entries.js";

const sac = contractAddress("sac");
const factory = contractAddress("factory");
const known = contractAddress("known account");
const policy = new Policy({ usdcSac: sac, factory, isKnownAccount: (a) => a === known });
const transfer = { from: known, to: accountAddress("recipient"), amount: 25_000_000n };

const denied = (fn: () => void, pattern: RegExp): void =>
  assert.throws(fn, (e: unknown) => e instanceof ApiError && e.code === "policy_denied" && e.status === 403 && pattern.test(e.message));

describe("Policy.assertCall", () => {
  it("allows transfer on the USDC SAC and deploy and predict_address on the factory", () => {
    policy.assertCall(sac, "transfer");
    policy.assertCall(factory, "deploy");
    policy.assertCall(factory, "predict_address");
  });

  it("denies every other function on those contracts", () => {
    for (const fn of ["approve", "burn", "mint", "transfer_from", "set_admin", "upgrade", "balance", ""]) denied(() => policy.assertCall(sac, fn), /does not call/);
    for (const fn of ["transfer", "upgrade", "set_admin", "get_account"]) denied(() => policy.assertCall(factory, fn), /does not call/);
  });

  it("denies the right function on the wrong contract, including known accounts and the relay's own accounts", () => {
    denied(() => policy.assertCall(known, "transfer"), /does not call/);
    denied(() => policy.assertCall(contractAddress("other"), "transfer"), /does not call/);
    denied(() => policy.assertCall(sac, "deploy"), /does not call/);
    denied(() => policy.assertCall(factory, "transfer"), /does not call/);
    denied(() => policy.assertCall(accountAddress("g account"), "transfer"), /does not call/);
  });
});

describe("Policy.assertKnownAccount", () => {
  it("accepts an account the factory deployed and rejects any other address", () => {
    policy.assertKnownAccount(known);
    denied(() => policy.assertKnownAccount(contractAddress("stranger")), /not an account deployed/);
    denied(() => policy.assertKnownAccount(accountAddress("g")), /not an account deployed/);
  });
});

describe("Policy.assertEntryMatchesTransfer", () => {
  const good = (): xdr.SorobanAuthorizationEntry => buildEntry({ transfer, contract: sac });

  it("accepts the entry the RPC records for the transfer", () => {
    policy.assertEntryMatchesTransfer(good(), transfer);
  });

  it("rejects each way the entry can differ from the request", () => {
    const cases: Array<[string, xdr.SorobanAuthorizationEntry, RegExp]> = [
      ["wrong contract", buildEntry({ transfer, contract: contractAddress("evil") }), /contract is not the USDC SAC/],
      ["wrong function", buildEntry({ transfer, contract: sac, fn: "approve" }), /function is not transfer/],
      ["wrong amount", buildEntry({ transfer: { ...transfer, amount: 26_000_000n }, contract: sac, credentialsAddress: known }), /argument amount differs/],
      ["wrong recipient", buildEntry({ transfer: { ...transfer, to: accountAddress("thief") }, contract: sac, credentialsAddress: known }), /argument to differs/],
      ["wrong sender", buildEntry({ transfer: { ...transfer, from: contractAddress("victim") }, contract: sac, credentialsAddress: known }), /argument from differs/],
      ["extra argument", buildEntry({ transfer, contract: sac, args: [...transferArgs(transfer), xdr.ScVal.scvVoid()] }), /wrong number of arguments/],
      ["a sub-invocation", buildEntry({ transfer, contract: sac, subInvocations: [buildEntry({ transfer, contract: sac }).rootInvocation] }), /sub-invocations/],
      ["credentials for another address", buildEntry({ transfer, contract: sac, credentialsAddress: contractAddress("someone else") }), /different address/],
      ["v1 credentials", buildEntry({ transfer, contract: sac, version: "v1" }), /not address v2/],
    ];
    for (const [name, entry, pattern] of cases) {
      try {
        policy.assertEntryMatchesTransfer(entry, transfer);
        assert.fail(`${name}: was accepted`);
      } catch (e) {
        assert.ok(e instanceof ApiError && e.code === "policy_denied" && pattern.test(e.message), `${name}: ${(e as Error).message}`);
      }
    }
  });

  it("rejects source-account credentials", () => {
    const entry = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: good().rootInvocation });
    denied(() => policy.assertEntryMatchesTransfer(entry, transfer), /unsupported credentials type/);
  });

  it("rejects a create-contract root invocation", () => {
    const create = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractHostFn(
        new xdr.CreateContractArgs({
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAsset(xdr.Asset.assetTypeNative()),
          executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
        }),
      ),
      subInvocations: [],
    });
    const entry = new xdr.SorobanAuthorizationEntry({ credentials: good().credentials, rootInvocation: create });
    denied(() => policy.assertEntryMatchesTransfer(entry, transfer), /root is not a contract call/);
  });

  it("accepts the real entry from the golden vector for its own request", () => {
    const f = fixture("prepare");
    const req = f.request as { from: string; to: string; amount: string };
    const real = entryFromBase64(f.response.authEntryXdr as string);
    const usdcSac = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
    const p = new Policy({ usdcSac, factory, isKnownAccount: () => true });
    p.assertEntryMatchesTransfer(real, { from: req.from, to: req.to, amount: BigInt(req.amount) });
    denied(() => p.assertEntryMatchesTransfer(real, { from: req.from, to: req.to, amount: BigInt(req.amount) + 1n }), /argument amount differs/);
  });
});
