/** `/v1/hiys/prepare`, `/v1/hiys/submit` and `GET /v1/hiys/:preparedId`: the SAC `transfer` strategy over the shared service. */
import type { SponsorshipLog } from "./claims.js";
import type { ChainGateway } from "./chain.js";
import { ApiError } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import type { ExpectedInvocation, Policy } from "./policy.js";
import { PreparedCallService, type CallStrategy, type PreparedServiceDeps } from "./prepared.js";
import type { DirectHiyView, PrepareRequest } from "./schemas.js";
import type { Store } from "./store.js";

export type { PrepareView, StatusView } from "./prepared.js";
export type HiyServiceDeps = PreparedServiceDeps & { sponsor?: SponsorshipLog; onBillSettled?: (billId: string) => void };

/** What the strategy needs to tie a hiy to the ask it pays (D-077). */
interface AskLinks {
  store: Store;
  mutex: KeyedMutex;
  now: () => number;
  /** Called once per bill, when its last share lands. */
  onBillSettled?: (billId: string) => void;
}

export class HiyStrategy implements CallStrategy<PrepareRequest> {
  readonly kinds = ["hiy"] as const;

  constructor(private readonly chain: ChainGateway, private readonly policy: Policy, private readonly sponsor?: SponsorshipLog, private readonly asks?: AskLinks) {}

  account = (req: PrepareRequest): string => req.from;
  kindOf = (): string => "hiy";
  hashParts = (req: PrepareRequest): string[] => [
    req.from, req.to, req.amount,
    ...(req.reason === undefined && req.askId === undefined && req.voiceId === undefined && req.billId === undefined ? [] : [req.reason ?? ""]),
    ...(req.askId === undefined && req.voiceId === undefined && req.billId === undefined ? [] : [req.askId ?? ""]),
    ...(req.voiceId === undefined && req.billId === undefined ? [] : [req.voiceId ?? ""]),
    ...(req.billId === undefined ? [] : [req.billId]),
  ];

  /**
   * A hiy that pays an ask must be exactly that ask: from its payer, to its asker, for its amount, while it is open and
   * nothing else is paying it. Anything else is refused before a transaction exists.
   */
  precheck = async (req: PrepareRequest): Promise<void> => {
    this.checkVoice(req);
    this.checkBill(req);
    if (req.askId === undefined) return;
    const ask = this.asks?.store.getAsk(req.askId);
    if (!ask) throw new ApiError("not_found", "no such ask");
    if (ask.state !== "open") throw new ApiError("conflict", `this ask is ${ask.state}`);
    if (req.from !== ask.payer) throw new ApiError("policy_denied", "only the person who was asked can pay this ask");
    if (req.to !== ask.asker) throw new ApiError("policy_denied", "an ask is paid to the person who asked");
    if (BigInt(req.amount) !== ask.amount) throw new ApiError("policy_denied", "the amount is not the amount that was asked");
  };
  /**
   * A hiy that pays a share of a bill must be exactly that share: from a member who owes it, to the person who paid the bill,
   * for the share's amount, while the share is unpaid and the bill open.
   */
  private checkBill(req: PrepareRequest): void {
    if (req.billId === undefined) return;
    if (req.askId !== undefined) throw new ApiError("invalid_request", "a hiy pays an ask or a bill, not both");
    const bill = this.asks?.store.getBill(req.billId);
    const share = bill?.shares.find((s) => s.address === req.from);
    // Someone who is not on the bill learns nothing: the same answer as for a bill that does not exist.
    if (!bill || !share) throw new ApiError("not_found", "no such bill");
    if (bill.state !== "open" || share.state === "paid") throw new ApiError("conflict", "this share is already paid");
    if (req.from === bill.creator) throw new ApiError("policy_denied", "the person who paid the bill owes no one");
    if (req.to !== bill.creator) throw new ApiError("policy_denied", "a share is paid to the person who paid the bill");
    if (BigInt(req.amount) !== share.amount) throw new ApiError("policy_denied", "the amount is not your share");
  }

  /** A voice note can only ride on a hiy from the wallet that recorded it to the wallet it was recorded for. */
  private checkVoice(req: PrepareRequest): void {
    if (req.voiceId === undefined) return;
    const voice = this.asks?.store.getVoiceMeta(req.voiceId);
    if (!voice) throw new ApiError("not_found", "no such voice note");
    if (voice.uploader !== req.from || voice.recipient !== req.to) throw new ApiError("policy_denied", "that voice note is not for this hiy");
  }

  describe = (req: PrepareRequest): { from: string; to: string; amount: bigint; params: string | null } => {
    const params = {
      ...(req.reason === undefined ? {} : { reason: req.reason }), ...(req.askId === undefined ? {} : { askId: req.askId }),
      ...(req.voiceId === undefined ? {} : { voiceId: req.voiceId }), ...(req.billId === undefined ? {} : { billId: req.billId }),
    };
    return { from: req.from, to: req.to, amount: BigInt(req.amount), params: Object.keys(params).length === 0 ? null : JSON.stringify(params) };
  };
  record = (req: PrepareRequest): Promise<{ entryXdr: string; latestLedger: number }> => this.chain.recordTransfer(this.transfer(req));
  expected = (req: PrepareRequest): ExpectedInvocation => ({ call: this.policy.transferCall(this.transfer(req)) });
  fromRecord = (t: { from: string; to: string; amount: bigint; idempotencyKey: string; params?: string | null }): PrepareRequest & { amount: string } => {
    const askId = paramOf(t.params, "askId");
    const voiceId = paramOf(t.params, "voiceId");
    const billId = paramOf(t.params, "billId");
    return { from: t.from, to: t.to, amount: t.amount.toString(), idempotencyKey: t.idempotencyKey, ...(askId === null ? {} : { askId }), ...(voiceId === null ? {} : { voiceId }), ...(billId === null ? {} : { billId }) };
  };
  /** A hiy that pays an ask is sent one at a time per ask, and only if no other hiy already pays it. */
  send: CallStrategy<PrepareRequest>["send"] = (req, signedEntryXdr, onSent) => {
    const askId = req.askId;
    if (req.billId !== undefined && this.asks) return this.sendShare(req, req.billId, signedEntryXdr, onSent, this.asks);
    if (askId === undefined || !this.asks) return this.chain.submitTransfer(this.transfer(req), signedEntryXdr, onSent);
    const { store, mutex } = this.asks;
    return mutex.run(`ask:${askId}`, async () => {
      const ask = store.getAsk(askId);
      if (!ask || ask.state === "paid") throw new ApiError("conflict", "this ask is already paid");
      const own = store.getHiyByKey(req.idempotencyKey);
      if (store.askHasOtherHiy(askId, own?.preparedId ?? "")) throw new ApiError("conflict", "another hiy is already paying this ask");
      return this.chain.submitTransfer(this.transfer(req), signedEntryXdr, onSent);
    });
  };

  /** A share is sent one at a time per share, and only if no other hiy already pays it (a double tap, a second device). */
  private sendShare(req: PrepareRequest, billId: string, signedEntryXdr: string, onSent: (txHash: string) => void, links: AskLinks): ReturnType<ChainGateway["submitTransfer"]> {
    const { store, mutex } = links;
    return mutex.run(`share:${billId}:${req.from}`, async () => {
      const bill = store.getBill(billId);
      const share = bill?.shares.find((s) => s.address === req.from);
      if (!bill || !share || bill.state !== "open" || share.state === "paid") throw new ApiError("conflict", "this share is already paid");
      const own = store.getHiyByKey(req.idempotencyKey);
      if (store.shareHasOtherHiy(billId, req.from, own?.preparedId ?? "")) throw new ApiError("conflict", "another hiy is already paying this share");
      return this.chain.submitTransfer(this.transfer(req), signedEntryXdr, onSent);
    });
  }

  /**
   * The hiy reached a final state. An ask is marked paid only here, only for a hiy that succeeded on chain, and only if it
   * is exactly the ask: the payer, the asker and the amount. The token is the canonical USDC by construction: `transfer`
   * builds the call on the one configured contract.
   */
  finished: NonNullable<CallStrategy<PrepareRequest>["finished"]> = (t, outcome, txHash) => {
    this.sponsor?.record("hiy", t.from, null, txHash);
    this.shareLanded(t, outcome, txHash);
    const askId = paramOf(t.params, "askId");
    if (outcome !== "success" || askId === null || !this.asks) return;
    const ask = this.asks.store.getAsk(askId);
    if (!ask || t.from !== ask.payer || t.to !== ask.asker || t.amount !== ask.amount) return;
    this.asks.store.markAskPaid(askId, t.preparedId, txHash, Math.floor(this.asks.now() / 1000));
  };

  /** A share is marked paid only for a hiy that succeeded on chain and is exactly the share; the bill settles, once, on the last. */
  private shareLanded(t: { preparedId: string; from: string; to: string; amount: bigint; params?: string | null }, outcome: string, txHash: string): void {
    const billId = paramOf(t.params, "billId");
    if (outcome !== "success" || billId === null || !this.asks) return;
    const { store, now } = this.asks;
    const bill = store.getBill(billId);
    const share = bill?.shares.find((s) => s.address === t.from);
    if (!bill || !share || t.to !== bill.creator || t.amount !== share.amount) return;
    const at = Math.floor(now() / 1000);
    if (!store.markSharePaid(billId, t.from, t.preparedId, txHash, at)) return;
    if (store.settleBillIfComplete(billId, at)) this.asks.onBillSettled?.(billId);
  }

  private transfer = (req: PrepareRequest): { from: string; to: string; amount: bigint } => ({ from: req.from, to: req.to, amount: BigInt(req.amount) });
}

const LIST_LIMIT = 200;

export class HiyService extends PreparedCallService<PrepareRequest> {
  constructor(d: HiyServiceDeps) {
    super(d, new HiyStrategy(d.chain, d.policy, d.sponsor, { store: d.store, mutex: d.mutex, now: d.now, ...(d.onBillSettled ? { onBillSettled: d.onBillSettled } : {}) }));
  }

  /** The direct hiys this account sent or received, newest first. Only sent ones (pending or settled) are listed. */
  list(account: string): DirectHiyView[] {
    return this.d.store.listDirectHiys(account, LIST_LIMIT).map((t) => {
      const voiceId = paramOf(t.params, "voiceId");
      const voice = voiceId === null ? undefined : this.d.store.getVoiceMeta(voiceId);
      return {
        preparedId: t.preparedId, idempotencyKey: t.idempotencyKey, from: t.from, to: t.to, amount: t.amount.toString(), reason: paramOf(t.params, "reason") ?? "",
        state: t.state === "success" ? "success" : "pending", txHash: t.txHash, createdAt: t.createdAt, askId: paramOf(t.params, "askId"),
        voice: voice ? { id: voice.id, durationMs: voice.durationMs } : null,
      } as const;
    });
  }
}

/** One text field of a hiy's stored parameters, or `null` when it is not there. */
function paramOf(params: string | null | undefined, key: "reason" | "askId" | "voiceId" | "billId"): string | null {
  if (!params) return null;
  try {
    const value = (JSON.parse(params) as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}
