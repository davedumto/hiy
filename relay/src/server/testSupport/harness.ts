/** Test-only: a real Fastify app on an in-memory database with a fake chain, a controllable clock and captured logs. */
import { randomBytes } from "node:crypto";
import { xdr } from "@stellar/stellar-sdk";
import type { FastifyInstance, InjectOptions } from "fastify";
import { entryFromBase64, entryToBase64 } from "../../entries.js";
import { generateSoftwarePasskey, withExpirationAndSignature } from "../../smartAccount.js";
import { buildApp } from "../app.js";
import { loadConfig, type RelayConfig } from "../config.js";
import { Attester } from "../escrow.js";
import type { OtpSender } from "../otp.js";
import { Policy } from "../policy.js";
import { Store } from "../store.js";
import { FakeChain, accountAddress } from "./fakeChain.js";

export interface Reply {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- test convenience
  headers: Record<string, unknown>;
}

export interface HarnessOptions {
  env?: Record<string, string | undefined>;
  chain?: FakeChain;
  /** Without it phone payments are off, as on a relay with no attester key. */
  attester?: Attester;
  otp?: OtpSender;
  /** Leave the escrow out, as on a relay where none is deployed. */
  noEscrow?: boolean;
}

export interface Passkey {
  credentialId: string;
  publicKey: string;
}

export class Harness {
  readonly clock = { now: 1_700_000_000_000 };
  readonly logs: Array<Record<string, unknown>> = [];
  readonly store = new Store(":memory:");
  readonly chain: FakeChain;
  readonly config: RelayConfig;
  readonly app: FastifyInstance;
  private counter = 0;

  constructor(options: HarnessOptions = {}) {
    this.chain = options.chain ?? new FakeChain();
    this.config = loadConfig({ NODE_ENV: "test", HIY_NETWORK: "testnet", HIY_DB_PATH: ":memory:", ...options.env });
    const policy = new Policy({ usdcSac: this.chain.usdcSac, factory: this.chain.factory, escrow: this.chain.escrow, isKnownAccount: (a) => this.store.getAccount(a) !== undefined });
    const stream = { write: (line: string): void => void this.logs.push(JSON.parse(line) as Record<string, unknown>) };
    this.app = buildApp({
      config: this.config,
      store: this.store,
      chain: this.chain,
      policy,
      now: () => this.clock.now,
      ...(options.noEscrow ? {} : { escrow: this.chain.escrow }),
      ...(options.attester ? { attester: options.attester } : {}),
      ...(options.otp ? { otp: options.otp } : {}),
      logger: { level: "warn", stream } as never,
    });
  }

  async close(): Promise<void> {
    await this.app.close();
    this.store.close();
  }

  async call(method: "GET" | "POST", url: string, body?: unknown, extra: Partial<InjectOptions> = {}): Promise<Reply> {
    const res = await this.app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }), ...extra } as InjectOptions);
    const text = res.body;
    return { status: res.statusCode, body: text ? JSON.parse(text) : undefined, headers: res.headers };
  }

  post = (url: string, body?: unknown, extra?: Partial<InjectOptions>): Promise<Reply> => this.call("POST", url, body, extra);
  get = (url: string, extra?: Partial<InjectOptions>): Promise<Reply> => this.call("GET", url, undefined, extra);

  newPasskey(): Passkey {
    const p = generateSoftwarePasskey();
    return { credentialId: randomBytes(16).toString("hex"), publicKey: p.publicKey65.toString("hex") };
  }

  uniqueKey(prefix = "key"): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  /** Predict, deploy and return the account's address. */
  async deployAccount(passkey: Passkey = this.newPasskey()): Promise<string> {
    const r = await this.post("/v1/accounts/deploy", { ...passkey, idempotencyKey: this.uniqueKey("deploy") });
    if (r.status !== 200) throw new Error(`deploy failed: ${JSON.stringify(r.body)}`);
    return r.body.address as string;
  }

  /** Prepare a transfer from a (new or given) deployed account. */
  async prepare(over: { from?: string; to?: string; amount?: string; idempotencyKey?: string; reason?: string; askId?: string; voiceId?: string; billId?: string } = {}): Promise<{ from: string; to: string; amount: string; reply: Reply; preparedId: string }> {
    const from = over.from ?? (await this.deployAccount());
    const to = over.to ?? accountAddress("recipient");
    const amount = over.amount ?? "25000000";
    const reply = await this.post("/v1/hiys/prepare", { from, to, amount, idempotencyKey: over.idempotencyKey ?? this.uniqueKey("prepare"), ...(over.reason === undefined ? {} : { reason: over.reason }), ...(over.askId === undefined ? {} : { askId: over.askId }), ...(over.voiceId === undefined ? {} : { voiceId: over.voiceId }), ...(over.billId === undefined ? {} : { billId: over.billId }) });
    return { from, to, amount, reply, preparedId: reply.body?.preparedId as string };
  }

  /** The prepared entry with an expiration and a fresh (fake) signature, as the client would send it. */
  sign(authEntryXdr: string, expiration = this.chain.ledger + 100): string {
    const signed = withExpirationAndSignature(entryFromBase64(authEntryXdr), expiration, xdr.ScVal.scvBytes(randomBytes(12)));
    return entryToBase64(signed);
  }

  /** Prepare and submit with a valid-looking signed entry. */
  async prepareAndSubmit(over: Parameters<Harness["prepare"]>[0] = {}): Promise<{ prepared: Awaited<ReturnType<Harness["prepare"]>>; signed: string; submit: Reply }> {
    const prepared = await this.prepare(over);
    if (prepared.reply.status !== 200) throw new Error(`prepare failed: ${JSON.stringify(prepared.reply.body)}`);
    const expiration = this.chain.ledger + 100;
    const signed = this.sign(prepared.reply.body.authEntryXdr, expiration);
    const submit = await this.post("/v1/hiys/submit", { preparedId: prepared.preparedId, signedAuthEntryXdr: signed, signatureExpirationLedger: expiration });
    return { prepared, signed, submit };
  }

  warnings(): Array<Record<string, unknown>> {
    return this.logs.filter((l) => l.level === 40);
  }
}
