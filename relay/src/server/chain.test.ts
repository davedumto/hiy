/** StellarGateway against a stubbed RPC client: error mapping, ordering and the source-account lock, all offline. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Account, Address, Keypair, Networks, SorobanDataBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import type { Deployments } from "../deployments.js";
import type { Network } from "../stellar.js";
import { StellarGateway, isContractNotFound } from "./chain.js";
import { SenderPool, senderKeypairs } from "./senders.js";
import { ApiError } from "./errors.js";
import { Policy } from "./policy.js";
import { contractErrorEvent } from "./testSupport/events.js";
import { buildEntry } from "./testSupport/entries.js";
import { accountAddress, contractAddress } from "./testSupport/fakeChain.js";

const sac = contractAddress("sac");
const factory = contractAddress("factory");
const verifier = contractAddress("verifier");
const transfer = { from: contractAddress("from"), to: accountAddress("to"), amount: 25_000_000n };
const keyData = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1), Buffer.alloc(16, 2)]);
const Status = rpc.Api.GetTransactionStatus;

const hash = (n: number): string => n.toString(16).padStart(64, "0");
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- stubs return partial RPC shapes

class StubRpc {
  readonly log: string[] = [];
  /** The source account of every transaction, in the order each read its sequence number. */
  readonly sources: string[] = [];
  getContractData: (...a: Any[]) => Promise<Any> = async () => ({});
  getLatestLedger: () => Promise<Any> = async () => ({ sequence: 500 });
  simulate: (tx: Any, leeway: Any, authMode: Any, upgraded: Any) => Promise<Any> = async () => simulationSuccess([]);
  send: (tx: Any) => Promise<Any> = async () => ({ status: "PENDING", hash: hash(1) });
  poll: (h: string) => Promise<Any> = async () => ({ status: Status.SUCCESS });
  get: (h: string) => Promise<Any> = async () => ({ status: Status.NOT_FOUND });

  async getAccount(publicKey: string): Promise<Account> {
    this.log.push("getAccount");
    this.sources.push(publicKey);
    return new Account(publicKey, "100");
  }
  async simulateTransaction(tx: Any, leeway: Any, authMode: Any, upgraded: Any): Promise<Any> {
    this.log.push(`simulate:${authMode ?? "record"}${upgraded ? ":upgraded" : ""}`);
    return this.simulate(tx, leeway, authMode, upgraded);
  }
  async sendTransaction(tx: Any): Promise<Any> {
    this.log.push("send");
    return this.send(tx);
  }
  async pollTransaction(h: string): Promise<Any> {
    this.log.push("poll");
    const r = await this.poll(h);
    this.log.push("polled");
    return r;
  }
  async getTransaction(h: string): Promise<Any> {
    this.log.push("getTransaction");
    return this.get(h);
  }
}

function simulationSuccess(auth: xdr.SorobanAuthorizationEntry[], retval: xdr.ScVal = xdr.ScVal.scvVoid()): Any {
  return { id: "1", latestLedger: 777, events: [], _parsed: true, transactionData: new SorobanDataBuilder(), minResourceFee: "1000", result: { auth, retval } };
}
const simulationError = (error: string, events: xdr.DiagnosticEvent[] = []): Any => ({ id: "1", latestLedger: 777, events, _parsed: true, error });

function setup(over: { policy?: Policy; senders?: Keypair[] } = {}): { gw: StellarGateway; stub: StubRpc; relay: Keypair } {
  const stub = new StubRpc();
  const relay = Keypair.random();
  const net = { passphrase: Networks.TESTNET, rpc: stub } as unknown as Network;
  const deployments = { contracts: { accountFactory: { id: factory }, webauthnVerifier: { id: verifier } } } as unknown as Deployments;
  const policy = over.policy ?? new Policy({ usdcSac: sac, factory, isKnownAccount: () => true });
  return { gw: new StellarGateway({ net, relay, deployments, usdcSac: sac, policy, pollSeconds: 30, ...(over.senders ? { senders: new SenderPool(over.senders) } : {}) }), stub, relay };
}

const entry = (): xdr.SorobanAuthorizationEntry => buildEntry({ transfer, contract: sac });
const entryXdr = (): string => entry().toXDR("base64");

async function rejects(p: Promise<unknown>, code: string, pattern?: RegExp): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof ApiError, `expected ApiError, got ${String(e)}`);
    assert.equal(e.code, code, e.message);
    if (pattern) assert.match(`${e.message} ${e.causeText ?? ""}`, pattern);
    return e;
  }
  throw new assert.AssertionError({ message: `expected rejection with ${code}` });
}

describe("isContractNotFound", () => {
  it("is true only for the plain object the RPC client throws for a 404", () => {
    assert.equal(isContractNotFound({ code: 404, message: "Contract data not found" }), true);
    assert.equal(isContractNotFound({ code: 500, message: "x" }), false);
    assert.equal(isContractNotFound({ code: "404" }), false);
    assert.equal(isContractNotFound(Object.assign(new Error("fetch failed"), { code: 404 })), false, "a real Error is a transport failure");
    for (const v of [null, undefined, "404", 404]) assert.equal(isContractNotFound(v), false);
  });
});

describe("StellarGateway.contractExists", () => {
  it("true when the instance is found, false for the 404 object, network_error for anything else", async () => {
    const { gw, stub } = setup();
    assert.equal(await gw.contractExists(factory), true);
    stub.getContractData = async () => { throw { code: 404, message: "Contract data not found for CAAA" }; };
    assert.equal(await gw.contractExists(factory), false);
    stub.getContractData = async () => { throw Object.assign(new Error("fetch failed"), { code: "ECONNREFUSED" }); };
    await rejects(gw.contractExists(factory), "network_error", /fetch failed/);
    stub.getContractData = async () => { throw { code: 500, message: "internal rpc error" }; };
    const e = await rejects(gw.contractExists(factory), "network_error");
    assert.equal(e.causeText, "internal rpc error (code 500)", "a plain-object error is readable");
  });
});

describe("StellarGateway.latestLedger", () => {
  it("returns the sequence, or network_error", async () => {
    const { gw, stub } = setup();
    assert.equal(await gw.latestLedger(), 500);
    stub.getLatestLedger = async () => { throw new Error("socket hang up"); };
    await rejects(gw.latestLedger(), "network_error", /socket hang up/);
  });
});

describe("StellarGateway.predictAddress", () => {
  it("reads the address the factory returns, in a read-only simulation", async () => {
    const { gw, stub } = setup();
    const predicted = contractAddress("predicted");
    stub.simulate = async () => simulationSuccess([], Address.fromString(predicted).toScVal());
    assert.equal(await gw.predictAddress(keyData), predicted);
    assert.deepEqual(stub.log.filter((l) => l.startsWith("simulate") || l === "send"), ["simulate:record"]);
  });
  it("a failed simulation is simulation_failed", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationError("HostError: Error(WasmVm, InvalidAction)");
    await rejects(gw.predictAddress(keyData), "simulation_failed", /WasmVm/);
  });
});

describe("StellarGateway.recordTransfer", () => {
  it("returns the single recorded entry and the simulation's ledger, asking the RPC for v2 credentials", async () => {
    const { gw, stub } = setup();
    const e = entry();
    stub.simulate = async () => simulationSuccess([e]);
    const r = await gw.recordTransfer(transfer);
    assert.deepEqual(r, { entryXdr: e.toXDR("base64"), latestLedger: 777 });
    assert.deepEqual(stub.log.filter((l) => l.startsWith("simulate")), ["simulate:record:upgraded"]);
  });

  it("fails if the simulation returns no entry or more than one", async () => {
    const { gw, stub } = setup();
    for (const auth of [[], [entry(), entry()]]) {
      stub.simulate = async () => simulationSuccess(auth);
      await rejects(gw.recordTransfer(transfer), "simulation_failed", new RegExp(`returned ${auth.length}`));
    }
  });

  it("puts the contract error and its name in the cause of a failed simulation", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationError("HostError: Error(Contract, #13)", [contractErrorEvent(3114)]);
    const e = await rejects(gw.recordTransfer(transfer), "simulation_failed");
    assert.match(e.causeText ?? "", /Error\(Contract, #3114\) \[ChallengeInvalid\]/);
  });

  it("never reaches the network when the policy forbids the call", async () => {
    const { gw, stub } = setup({ policy: new Policy({ usdcSac: contractAddress("another sac"), factory, isKnownAccount: () => true }) });
    await rejects(gw.recordTransfer(transfer), "policy_denied");
    assert.deepEqual(stub.log, []);
  });
});

describe("StellarGateway.submitTransfer", () => {
  it("simulates in enforcing mode, sends, reports the hash before it polls, and returns success", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([entry()]);
    stub.send = async () => ({ status: "PENDING", hash: hash(5) });
    const sentAt: string[] = [];
    const result = await gw.submitTransfer(transfer, entryXdr(), (h) => sentAt.push(`${h}@${stub.log.length}:${stub.log.at(-1)}`));
    assert.deepEqual(result, { txHash: hash(5), outcome: { status: "success" } });
    assert.deepEqual(stub.log.filter((l) => l !== "getAccount"), ["simulate:enforce", "send", "poll", "polled"]);
    assert.equal(sentAt.length, 1);
    assert.match(sentAt[0]!, /@\d+:send$/, "onSent ran right after send and before poll");
  });

  it("a rejected simulation sends nothing and says why", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationError("HostError: Error(Auth, InvalidAction)", [contractErrorEvent(3114)]);
    let sent = false;
    const e = await rejects(gw.submitTransfer(transfer, entryXdr(), () => { sent = true; }), "simulation_failed");
    assert.match(e.causeText ?? "", /#3114\) \[ChallengeInvalid\]/);
    assert.equal(sent, false);
    assert.ok(!stub.log.includes("send"));
  });

  it("TRY_AGAIN_LATER and ERROR are network_error, name the reason, and never call onSent", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([entry()]);
    let sent = 0;
    stub.send = async () => ({ status: "TRY_AGAIN_LATER", hash: hash(1) });
    await rejects(gw.submitTransfer(transfer, entryXdr(), () => sent++), "network_error", /TRY_AGAIN_LATER/);
    const errorResult = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("100"), result: xdr.TransactionResultResult.txBadSeq(), ext: xdr.TransactionResultExt.fromXDR(Buffer.from([0, 0, 0, 0])) });
    stub.send = async () => ({ status: "ERROR", hash: hash(1), errorResult });
    await rejects(gw.submitTransfer(transfer, entryXdr(), () => sent++), "network_error", /txBadSeq/);
    assert.equal(sent, 0);
    assert.ok(!stub.log.includes("poll"));
  });

  it("a DUPLICATE answer is treated as sent", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([entry()]);
    stub.send = async () => ({ status: "DUPLICATE", hash: hash(9) });
    assert.deepEqual((await gw.submitTransfer(transfer, entryXdr(), () => undefined)).txHash, hash(9));
  });

  it("not found after the poll window is `pending`; FAILED carries the decoded result and events", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([entry()]);
    stub.poll = async () => ({ status: Status.NOT_FOUND });
    assert.deepEqual((await gw.submitTransfer(transfer, entryXdr(), () => undefined)).outcome, { status: "pending" });

    const failed = new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString("100"),
      result: xdr.TransactionResultResult.txFailed([xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped()))]),
      ext: xdr.TransactionResultExt.fromXDR(Buffer.from([0, 0, 0, 0])),
    });
    stub.poll = async () => ({ status: Status.FAILED, resultXdr: failed, diagnosticEventsXdr: [contractErrorEvent(3114)] });
    const outcome = (await gw.submitTransfer(transfer, entryXdr(), () => undefined)).outcome;
    assert.equal(outcome.status, "failed");
    assert.match(outcome.status === "failed" ? outcome.cause : "", /txFailed \[invokeHostFunction: invokeHostFunctionTrapped\].*#3114\) \[ChallengeInvalid\]/);
  });

  it("an RPC failure while sending is network_error", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([entry()]);
    stub.send = async () => { throw new Error("ECONNRESET"); };
    await rejects(gw.submitTransfer(transfer, entryXdr(), () => undefined), "network_error", /ECONNRESET/);
  });

  it("sends from the relay account one at a time: the next one starts only after the last was confirmed", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([entry()]);
    let n = 0;
    stub.send = async () => ({ status: "PENDING", hash: hash(++n) });
    stub.poll = async () => { await sleep(15); return { status: Status.SUCCESS }; };
    await Promise.all([gw.submitTransfer(transfer, entryXdr(), () => undefined), gw.submitTransfer(transfer, entryXdr(), () => undefined)]);
    const order = stub.log.filter((l) => l === "getAccount" || l === "polled");
    assert.deepEqual(order, ["getAccount", "polled", "getAccount", "polled"], "the second transaction read its sequence number after the first confirmed");
  });
});

describe("StellarGateway with sender accounts (D-092)", () => {
  const slowChain = (stub: StubRpc): { live: () => number; peak: () => number } => {
    let live = 0;
    let peak = 0;
    let n = 0;
    stub.simulate = async () => simulationSuccess([entry()]);
    stub.send = async () => ({ status: "PENDING", hash: hash(++n) });
    stub.poll = async () => {
      live++;
      peak = Math.max(peak, live);
      await sleep(20);
      live--;
      return { status: Status.SUCCESS };
    };
    return { live: () => live, peak: () => peak };
  };

  it("five at once go out from five different accounts, none of them the relay account, with no wait between", async () => {
    const senders = Array.from({ length: 5 }, () => Keypair.random());
    const { gw, stub, relay } = setup({ senders });
    const chain = slowChain(stub);
    await Promise.all(Array.from({ length: 5 }, () => gw.submitTransfer(transfer, entryXdr(), () => undefined)));
    assert.equal(new Set(stub.sources).size, 5, "every transaction had its own source, so no two share a sequence number");
    assert.ok(!stub.sources.includes(relay.publicKey()));
    assert.deepEqual([...stub.sources].sort(), senders.map((c) => c.publicKey()).sort());
    assert.equal(chain.peak(), 5, "all five were in flight together");
  });

  it("a sixth waits for a free account and reuses one only after its transaction was confirmed", async () => {
    const senders = Array.from({ length: 5 }, () => Keypair.random());
    const { gw, stub } = setup({ senders });
    const chain = slowChain(stub);
    await Promise.all(Array.from({ length: 6 }, () => gw.submitTransfer(transfer, entryXdr(), () => undefined)));
    assert.equal(stub.sources.length, 6);
    assert.equal(chain.peak(), 5, "never more in flight than there are accounts");
    assert.equal(new Set(stub.sources).size, 5);
    assert.equal(chain.live(), 0);
  });

  it("an account whose transaction failed is given back, so the pool does not run dry", async () => {
    const { gw, stub } = setup({ senders: [Keypair.random()] });
    stub.simulate = async () => simulationError("boom");
    await rejects(gw.submitTransfer(transfer, entryXdr(), () => undefined), "simulation_failed");
    await rejects(gw.submitTransfer(transfer, entryXdr(), () => undefined), "simulation_failed");
    assert.equal(stub.sources.length, 2);
  });

  it("the faucet still sends from the relay account, one at a time, because the relay account is the one holding the USDC", async () => {
    const senders = [Keypair.random(), Keypair.random()];
    const { gw, stub, relay } = setup({ senders });
    stub.simulate = async () => simulationSuccess([]);
    await Promise.all([gw.sendFaucet(accountAddress("a"), 10_000_000n), gw.sendFaucet(accountAddress("b"), 10_000_000n)]);
    assert.deepEqual(stub.sources, [relay.publicKey(), relay.publicKey()]);
  });
});

describe("SenderPool", () => {
  it("needs an account and refuses the same one twice", () => {
    assert.throws(() => new SenderPool([]), /at least one/);
    const k = Keypair.random();
    assert.throws(() => new SenderPool([k, k]), /twice/);
  });

  it("hands waiting work an account in the order it asked", async () => {
    const pool = new SenderPool([Keypair.random()]);
    const order: number[] = [];
    await Promise.all([1, 2, 3].map((n) => pool.lease(async () => { await sleep(5); order.push(n); })));
    assert.deepEqual(order, [1, 2, 3]);
  });

  it("gives the account back when the work throws", async () => {
    const pool = new SenderPool([Keypair.random()]);
    await assert.rejects(pool.lease(async () => { throw new Error("no"); }), /no/);
    assert.equal(await pool.lease(async () => "ok"), "ok");
  });
});

describe("senderKeypairs", () => {
  it("reads a comma separated list, ignores blanks, and is empty when unset", () => {
    const [a, b] = [Keypair.random(), Keypair.random()];
    assert.equal(senderKeypairs({}, (s) => Keypair.fromSecret(s)).length, 0);
    const got = senderKeypairs({ RELAY_SENDER_SECRETS: ` ${a.secret()}, ,${b.secret()},` }, (s) => Keypair.fromSecret(s));
    assert.deepEqual(got.map((k) => k.publicKey()), [a.publicKey(), b.publicKey()]);
  });

  it("a bad entry fails by position and never repeats the secret", () => {
    const a = Keypair.random();
    assert.throws(() => senderKeypairs({ RELAY_SENDER_SECRETS: `${a.secret()},SNOTAKEY` }, (s) => Keypair.fromSecret(s)), (e: Error) => /entry 2/.test(e.message) && !e.message.includes("SNOTAKEY"));
  });
});

describe("StellarGateway.deployAccount", () => {
  const deployed = contractAddress("deployed account");
  it("returns the address the factory returned and the transaction hash", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([], Address.fromString(deployed).toScVal());
    stub.send = async () => ({ status: "PENDING", hash: hash(3) });
    stub.poll = async () => ({ status: Status.SUCCESS, returnValue: Address.fromString(deployed).toScVal() });
    assert.deepEqual(await gw.deployAccount(keyData), { address: deployed, txHash: hash(3) });
  });

  it("an unconfirmed deploy is network_error that names the transaction, so a retry can find it", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([]);
    stub.send = async () => ({ status: "PENDING", hash: hash(4) });
    stub.poll = async () => ({ status: Status.NOT_FOUND });
    const e = await rejects(gw.deployAccount(keyData), "network_error", /not confirmed/);
    assert.match(e.causeText ?? "", new RegExp(hash(4)));
  });

  it("a deploy that fails on chain is transaction_failed with the cause", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([]);
    const failed = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("100"), result: xdr.TransactionResultResult.txBadSeq(), ext: xdr.TransactionResultExt.fromXDR(Buffer.from([0, 0, 0, 0])) });
    stub.poll = async () => ({ status: Status.FAILED, resultXdr: failed });
    await rejects(gw.deployAccount(keyData), "transaction_failed", /txBadSeq/);
  });

  it("a confirmed deploy that returns no address is an internal error", async () => {
    const { gw, stub } = setup();
    stub.simulate = async () => simulationSuccess([]);
    stub.poll = async () => ({ status: Status.SUCCESS });
    await rejects(gw.deployAccount(keyData), "internal");
  });
});

describe("StellarGateway.getTransaction", () => {
  it("maps SUCCESS, NOT_FOUND and FAILED", async () => {
    const { gw, stub } = setup();
    stub.get = async () => ({ status: Status.SUCCESS });
    assert.deepEqual(await gw.getTransaction(hash(1)), { status: "success" });
    stub.get = async () => ({ status: Status.NOT_FOUND });
    assert.deepEqual(await gw.getTransaction(hash(1)), { status: "pending" });
    const failed = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("100"), result: xdr.TransactionResultResult.txInsufficientFee(), ext: xdr.TransactionResultExt.fromXDR(Buffer.from([0, 0, 0, 0])) });
    stub.get = async () => ({ status: Status.FAILED, resultXdr: failed });
    assert.deepEqual(await gw.getTransaction(hash(1)), { status: "failed", cause: "txInsufficientFee" });
    stub.get = async () => { throw new Error("timeout"); };
    await rejects(gw.getTransaction(hash(1)), "network_error", /timeout/);
  });
});
