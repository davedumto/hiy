/** A `SocialClient` in memory: records what was sent, answers what a test sets. */
import { RelayError } from "../../src/wallet/relayClient.ts";
import type { Ask, Bill, DirectHiy, Hiyve, HiyRequest, PreparedHiy, Session, SocialClient, VoiceUpload } from "../../src/wallet/social.ts";

export class FakeSocial implements SocialClient {
  readonly calls: string[] = [];
  readonly prepared: HiyRequest[] = [];
  readonly submitted: Array<{ preparedId: string; signedAuthEntryXdr: string; signatureExpirationLedger: number }> = [];
  readonly sessionFields: unknown[] = [];
  /** What `prepareHiy` answers; a test may replace it to hand back a different entry. */
  prepareAnswer: (request: HiyRequest) => PreparedHiy = () => { throw new Error("set prepareAnswer"); };
  /** Session lifetime in seconds from `clock`, and the clock the fake relay uses. */
  sessionSeconds = 86_400;
  clock = 1_700_000_000;
  /** The next calls with a token fail with this status (then clear). */
  rejectTokens = 0;
  failWith: RelayError | null = null;
  hiyList: DirectHiy[] = [];
  askList: Ask[] = [];
  voices = new Map<string, Uint8Array>();
  tags = new Map<string, string>();
  private n = 0;
  readonly tokens: string[] = [];

  private note(call: string): void {
    this.calls.push(call);
    if (this.failWith !== null) { const e = this.failWith; this.failWith = null; throw e; }
  }
  private auth(token: string, call: string): void {
    this.note(call);
    if (this.rejectTokens > 0) { this.rejectTokens--; throw new RelayError(401, "unauthorized", "the session ended"); }
    if (!this.tokens.includes(token)) throw new RelayError(401, "unauthorized", "unknown token");
  }

  async tagAddress(tag: string) { this.note("tagAddress"); return this.tags.get(tag) ?? null; }
  async openSession(fields: unknown): Promise<Session> {
    this.note("openSession");
    this.sessionFields.push(fields);
    const token = (++this.n).toString(16).padStart(64, "0");
    this.tokens.push(token);
    return { token, expiresAt: this.clock + this.sessionSeconds };
  }
  async closeSession() { this.note("closeSession"); }
  async prepareHiy(request: HiyRequest) { this.note("prepareHiy"); this.prepared.push(request); return this.prepareAnswer(request); }
  async submitHiy(preparedId: string, signedAuthEntryXdr: string, signatureExpirationLedger: number) {
    this.note("submitHiy");
    this.submitted.push({ preparedId, signedAuthEntryXdr, signatureExpirationLedger });
    return { txHash: "cd".repeat(32), status: "success" as const };
  }
  async hiys() { this.note("hiys"); return this.hiyList; }
  async createAsk(token: string, request: { to: string; amount: bigint; reason?: string; idempotencyKey: string }): Promise<Ask> {
    this.auth(token, "createAsk");
    const ask: Ask = { id: "a".repeat(16), asker: "ME", payer: request.to, amount: request.amount, reason: request.reason ?? "", state: "open", createdAt: this.clock, updatedAt: this.clock, paidTxHash: null };
    this.askList.push(ask);
    return ask;
  }
  async asks(token: string) { this.auth(token, "asks"); return this.askList; }
  async cancelAsk(token: string, id: string): Promise<Ask> { this.auth(token, "cancelAsk"); return { ...this.askList.find((a) => a.id === id)!, state: "cancelled" }; }
  async declineAsk(token: string, id: string): Promise<Ask> { this.auth(token, "declineAsk"); return { ...this.askList.find((a) => a.id === id)!, state: "declined" }; }
  async uploadVoice(token: string, _to: string, audio: Uint8Array): Promise<VoiceUpload> {
    this.auth(token, "uploadVoice");
    const id = "b".repeat(16);
    this.voices.set(id, audio);
    return { id, durationMs: 1200, size: audio.length };
  }
  avatars = new Map<string, Uint8Array>();
  /** Whose picture `uploadAvatar` and `deleteAvatar` change: the account the fake session belongs to. */
  self = "ME";
  async uploadAvatar(token: string, jpeg: Uint8Array) { this.auth(token, "uploadAvatar"); this.avatars.set(this.self, jpeg); }
  async deleteAvatar(token: string) { this.auth(token, "deleteAvatar"); this.avatars.delete(this.self); }
  async downloadAvatar(token: string, address: string) { this.auth(token, "downloadAvatar"); return this.avatars.get(address) ?? null; }
  async downloadVoice(token: string, id: string) { this.auth(token, "downloadVoice"); return this.voices.get(id) ?? new Uint8Array(); }
  hiyveList: Hiyve[] = [];
  billList: Bill[] = [];
  async createHiyve(token: string, request: { name?: string; members: string[]; idempotencyKey: string }): Promise<Hiyve> {
    this.auth(token, "createHiyve");
    const hiyve: Hiyve = { id: (this.hiyveList.length + 1).toString(16).padStart(16, "0"), name: request.name ?? "Our hiyve", creator: "ME", createdAt: this.clock, members: [{ address: "ME", joinedAt: this.clock }, ...request.members.map((address) => ({ address, joinedAt: this.clock }))] };
    this.hiyveList.push(hiyve);
    return hiyve;
  }
  async hiyves(token: string): Promise<Hiyve[]> { this.auth(token, "hiyves"); return this.hiyveList; }
  async hiyve(token: string, id: string): Promise<Hiyve> { this.auth(token, "hiyve"); return this.hiyveList.find((h) => h.id === id)!; }
  readonly billRequests: Array<{ hiyveId: string; request: { title: string; total: bigint; idempotencyKey: string; owing?: string[]; includeMe?: boolean } }> = [];
  async createBill(token: string, hiyveId: string, request: { title: string; total: bigint; idempotencyKey: string; owing?: string[]; includeMe?: boolean }): Promise<Bill> {
    this.auth(token, "createBill");
    this.billRequests.push({ hiyveId, request });
    const owing = request.owing ?? [];
    const people = [...owing, ...(request.includeMe === false ? [] : ["ME"])];
    const each = request.total / BigInt(people.length);
    const bill: Bill = { id: "b".repeat(15) + (this.billList.length + 1), hiyveId, creator: "ME", title: request.title, total: request.total, state: "open", createdAt: this.clock, settledAt: null, shares: people.map((address) => ({ address, amount: each, state: address === "ME" ? "paid" as const : "unpaid" as const, paidTxHash: address === "ME" ? "aa".repeat(32) : null })) };
    this.billList.push(bill);
    return structuredClone(bill);
  }
  async bills(token: string, hiyveId: string): Promise<Bill[]> { this.auth(token, "bills"); return structuredClone(this.billList.filter((b) => b.hiyveId === hiyveId)); }
}
