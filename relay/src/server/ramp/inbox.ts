/**
 * The ramp inbox and the ramp orders that use it (D-124, D-125, K2). Linq takes only classic G addresses for deliveries and refunds,
 * so a G account the relay controls sits between the user's C wallet and Linq:
 *
 *   off-ramp: wallet --(the person signs a hiy to the inbox)--> inbox --(classic payment)--> Linq's deposit address
 *   on-ramp:  Linq --> inbox --(USDC SAC transfer)--> wallet
 *   refund:   Linq --> inbox --(USDC SAC transfer)--> wallet
 *
 * Every hop is written to `ramp_hops` with its transaction hash. A hop that may have been sent is never sent again by itself: its
 * claim stays at "sending", an alert names the order, and a person looks at the chain. Money the inbox holds for more than 15
 * minutes raises an alert too (temporary custody, D-125).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { formatUnits } from "../../usdc.js";
import { checkLimits, type RampLimits } from "./limits.js";
import { RampError, maskedBankLabel, type RampProvider } from "./provider.js";
import { RampStore, type RampOrderRow } from "./rampStore.js";
import { needsPolling, needsRefundForward, refundForwarded, transition, type RampState } from "./states.js";

/** How long money may sit in the inbox before someone is told. */
export const INBOX_ALERT_AFTER_SECONDS = 15 * 60;
/** Linq's off-ramp deposit window. The inbox stops paying a deposit address a little before it ends. */
export const OFFRAMP_WINDOW_SECONDS = 10 * 60;
const WINDOW_MARGIN_SECONDS = 30;

/** The chain side of the inbox. A real one signs with the inbox key; tests use a fake. */
export interface InboxChain {
  /** The inbox's classic G address. */
  readonly inboxAddress: string;
  inboxBalance(): Promise<bigint>;
  /** A USDC transfer from the inbox to the Hiy wallet (a C address), through the token contract. */
  sendToWallet(to: string, amount: bigint): Promise<{ txHash: string }>;
  /** A classic USDC payment from the inbox to Linq's deposit address (a G address). */
  sendToDeposit(to: string, amount: bigint): Promise<{ txHash: string }>;
}

/** A chain call that failed before anything was sent (no signature went out), so it is safe to try again. */
export class NotSent extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotSent";
  }
}

export interface RampServiceDeps {
  store: RampStore;
  provider: RampProvider;
  chain: InboxChain;
  limits: RampLimits;
  /** Seconds. */
  now: () => number;
  /** What a wallet has started in the last day, for the cap: ramp orders, plus (on mainnet) hiys. */
  startedToday?: (account: string, since: number) => bigint;
  newId?: () => string;
  /** Called for anything a person has to look at. Never given a secret. */
  alert: (message: string) => void;
}

export class RampServiceError extends Error {
  constructor(readonly code: "not_ready" | "wrong_state" | "not_found" | "window_passed" | "no_trustline", message: string) {
    super(message);
    this.name = "RampServiceError";
  }
}

export interface StartedOfframp {
  readonly order: RampOrderRow;
  /** Where the person's hiy goes (the inbox), and how much. */
  readonly inboxAddress: string;
}

export class RampService {
  constructor(private readonly d: RampServiceDeps) {}

  private get store(): RampStore { return this.d.store; }
  private newId(): string { return (this.d.newId ?? randomUUID)(); }

  private hop(order: RampOrderRow, hop: string, fields: { txHash?: string; amountUnits?: bigint; detail?: string } = {}): void {
    this.store.addHop(order.id, hop, this.d.now(), fields);
  }

  // --- starting orders --------------------------------------------------------------------------------------------------

  /**
   * Starts an off-ramp: checks the caps and the inbox trustline, verifies the bank, and asks Linq for an order with the inbox as
   * its refund address. The same `clientKey` again returns the same order and never makes a second one at Linq.
   */
  async startOfframp(input: { account: string; amountUnits: bigint; bankCode: string; accountNumber: string; clientKey: string }): Promise<StartedOfframp> {
    const existing = this.store.byClientKey(input.account, input.clientKey);
    if (existing !== undefined && existing.providerOrderId !== null) return { order: existing, inboxAddress: this.d.chain.inboxAddress };
    if (existing === undefined) this.checkCaps(input.account, input.amountUnits);

    const trust = await this.d.provider.trustline(this.d.chain.inboxAddress);
    if (trust.trustsUsdc === false) throw new RampServiceError("no_trustline", "the inbox holds no USDC trustline");
    const bank = await this.d.provider.verifyBank({ bankCode: input.bankCode, accountNumber: input.accountNumber });

    const now = this.d.now();
    let order = existing;
    if (order === undefined) {
      const id = this.newId();
      order = this.store.insert({ id, direction: "offramp", provider: this.d.provider.name, account: input.account, amountUnits: input.amountUnits, providerKey: randomBytes(16).toString("hex"), clientKey: input.clientKey, customerRef: id, bankLabel: maskedBankLabel(bank) }, now);
    }
    try {
      // The key stored on the order is the one sent, every time: a retry of this order is the same order at Linq.
      const made = await this.d.provider.createOfframp({ amountUnits: order.amountUnits, bank, refundAddress: this.d.chain.inboxAddress, customerRef: order.customerRef, idempotencyKey: order.providerKey });
      this.store.update(order.id, { providerOrderId: made.id, depositAddress: made.depositAddress, amountNgn: made.amountNgn, rawStatus: made.rawStatus, state: made.state, expiresAt: now + OFFRAMP_WINDOW_SECONDS }, now);
      this.hop(order, "linq_order_created", { amountUnits: made.amountUnits, detail: `linq order ${made.id}` });
    } catch (e) {
      // A refusal means no order exists at Linq and none will: the row goes, so the person can try again. A doubt keeps it, and the same key.
      if (e instanceof RampError && !e.maybeDelivered && existing === undefined) this.store.deleteUnstarted(order.id);
      throw e;
    }
    return { order: this.store.get(order.id)!, inboxAddress: this.d.chain.inboxAddress };
  }

  /**
   * Starts an on-ramp for a customer Linq has verified. Linq documents no idempotency key here, so the order is written first, a
   * doubt is never retried by itself, and the same `clientKey` returns what was written.
   */
  async startOnramp(input: { account: string; customerRef: string; amountUnits: bigint; clientKey: string }): Promise<RampOrderRow & { payTo: { accountNumber: string; bankName: string; accountName: string; amountNgn: string } | null }> {
    const existing = this.store.byClientKey(input.account, input.clientKey);
    if (existing !== undefined) return { ...existing, payTo: null };
    this.checkCaps(input.account, input.amountUnits);
    const trust = await this.d.provider.trustline(this.d.chain.inboxAddress);
    if (trust.trustsUsdc === false) throw new RampServiceError("no_trustline", "the inbox holds no USDC trustline");
    const rate = await this.d.provider.onrampRate();
    const now = this.d.now();
    const id = this.newId();
    this.store.insert({ id, direction: "onramp", provider: this.d.provider.name, account: input.account, amountUnits: input.amountUnits, providerKey: randomBytes(16).toString("hex"), clientKey: input.clientKey, customerRef: input.customerRef }, now);
    try {
      const made = await this.d.provider.createOnramp({ customerRef: input.customerRef, amountUnits: input.amountUnits, walletAddress: this.d.chain.inboxAddress, rate: rate.ngnPerUsd });
      this.store.update(id, { providerOrderId: made.id, amountNgn: made.amountNgn, rawStatus: made.rawStatus, state: made.state, expiresAt: made.expiresAt }, now);
      this.hop(this.store.get(id)!, "linq_order_created", { amountUnits: made.amountUnits, detail: `linq order ${made.id}` });
      return { ...this.store.get(id)!, payTo: { accountNumber: made.accountNumber, bankName: made.bankName, accountName: made.accountName, amountNgn: made.amountNgn } };
    } catch (e) {
      if (e instanceof RampError && !e.maybeDelivered) this.store.deleteUnstarted(id);
      else this.store.update(id, { alert: "the on-ramp order may exist at Linq; check before starting another" }, now);
      throw e;
    }
  }

  private checkCaps(account: string, amountUnits: bigint): void {
    const now = this.d.now();
    const since = now - 24 * 3600;
    const started = (this.d.startedToday ?? ((a, s) => this.store.startedSince(a, s)))(account, since);
    checkLimits(this.d.limits, amountUnits, started);
  }

  // --- the off-ramp's second hop ------------------------------------------------------------------------------------------

  /**
   * The person's hiy to the inbox has landed: pay Linq's deposit address from the inbox. Only inside the deposit window, only once,
   * and only when the inbox holds the money. Returns what happened.
   */
  async userDeposited(orderId: string): Promise<"paid" | "waiting" | "window_passed" | "already_paid"> {
    const order = this.require(orderId);
    if (order.direction !== "offramp" || order.depositAddress === null || order.expiresAt === null) throw new RampServiceError("wrong_state", "this is not an off-ramp order that is waiting for a deposit");
    if (order.depositState === "sent" || order.depositState === "sending") return "already_paid";
    if (order.state !== "awaiting") throw new RampServiceError("wrong_state", `the order is ${order.state}`);
    const now = this.d.now();
    if (now > order.expiresAt - WINDOW_MARGIN_SECONDS) {
      // Too late to pay Linq: its order will time out, and the reconcile job then sends the money from the inbox back to the wallet.
      // Only if the person's money is in the inbox: an order nobody paid into has nothing to send back.
      if ((await this.d.chain.inboxBalance()) >= order.amountUnits && this.store.claim(order.id, "deposit_state", null, "received", now)) {
        this.hop(order, "deposit_window_passed", { amountUnits: order.amountUnits });
      }
      return "window_passed";
    }
    if ((await this.d.chain.inboxBalance()) < order.amountUnits) return "waiting";
    // Read again after the wait, and take the claim in one step: of two callers at once, only one gets it.
    const fresh = this.require(order.id);
    if (fresh.depositState === "sending" || fresh.depositState === "sent") return "already_paid";
    if (!this.store.claim(fresh.id, "deposit_state", fresh.depositState, "sending", this.d.now())) return "already_paid";
    if (fresh.depositState === null) this.hop(fresh, "wallet_to_inbox_seen", { amountUnits: fresh.amountUnits });
    try {
      const sent = await this.d.chain.sendToDeposit(order.depositAddress, order.amountUnits);
      this.store.update(order.id, { depositState: "sent" }, this.d.now());
      this.hop(order, "inbox_to_linq", { txHash: sent.txHash, amountUnits: order.amountUnits, detail: `to ${order.depositAddress}` });
      return "paid";
    } catch (e) {
      this.settleFailedSend(order, "deposit_state", "received", e, "paying Linq's deposit address");
      throw e;
    }
  }

  // --- reading Linq -----------------------------------------------------------------------------------------------------

  /** What Linq said about an order, from a webhook or a poll. Moves the order forward only. Returns the new state. */
  applyStatus(order: RampOrderRow, rawStatus: string, amounts: { amountUnits?: bigint | null; amountNgn?: string | null } = {}): RampState {
    const now = this.d.now();
    const t = transition(order.direction, order.state, rawStatus);
    switch (t.kind) {
      case "moved":
        this.store.update(order.id, { state: t.to, rawStatus, ...(amounts.amountNgn != null ? { amountNgn: amounts.amountNgn } : {}) }, now);
        this.hop(order, "status", { detail: `${t.from} -> ${t.to} (${rawStatus})`, ...(amounts.amountUnits != null ? { amountUnits: amounts.amountUnits } : {}) });
        return t.to;
      case "unknown":
        this.store.update(order.id, { alert: `unknown status from Linq: ${rawStatus.slice(0, 80)}` }, now);
        this.d.alert(`ramp order ${order.id}: Linq sent a status that is not in the reference (${rawStatus.slice(0, 80)}); the order was left as it is`);
        return t.state;
      default:
        return t.state;
    }
  }

  /** Polls Linq for every order that is not final, then sends back what is owed to wallets, then looks at the inbox. */
  async reconcile(): Promise<{ polled: number; forwarded: number; problems: string[] }> {
    const problems: string[] = [];
    let polled = 0;
    const open = this.store.inStates(["awaiting", "processing", "paid_out", "failed", "refunding"]).filter((o) => needsPolling(o.direction, o.state) && o.providerOrderId !== null);
    for (const order of open) {
      try {
        const status = order.direction === "offramp" ? await this.d.provider.offrampStatus(order.providerOrderId!) : await this.d.provider.onrampStatus(order.customerRef, order.providerOrderId!);
        polled++;
        this.applyStatus(order, status.rawStatus, status);
      } catch (e) {
        problems.push(`order ${order.id}: ${e instanceof Error ? e.message : String(e)}`);
        if (e instanceof RampError && e.failure === "rate_limited") break; // the rest wait for the next round
      }
    }
    const forwarded = await this.forwardOwed(problems);
    await this.checkInbox();
    return { polled, forwarded, problems };
  }

  // --- sending money back to wallets ----------------------------------------------------------------------------------------

  /** Orders whose USDC now sits in the inbox and belongs to the wallet. */
  private owed(): RampOrderRow[] {
    return this.store
      .inStates(["completed", "failed", "expired"])
      .filter((o) => o.forwardState === null && o.alert === null)
      .filter(
        (o) =>
          (o.direction === "onramp" && o.state === "completed") ||
          // A failed off-ramp is refunded to the inbox only if the inbox paid Linq; if the money never left the inbox it is still there.
          (o.direction === "offramp" && o.state === "failed" && (o.depositState === "sent" || o.depositState === "received")) ||
          (o.direction === "offramp" && o.state === "expired" && o.depositState === "received"),
      );
  }

  private async forwardOwed(problems: string[]): Promise<number> {
    let sent = 0;
    for (const order of this.owed()) {
      try {
        if (await this.forward(order)) sent++;
      } catch (e) {
        problems.push(`forward ${order.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return sent;
  }

  /** Sends one order's USDC from the inbox to its wallet. Waits (returns false) until the inbox holds it. One caller wins the claim. */
  async forward(order: RampOrderRow): Promise<boolean> {
    const now = this.d.now();
    if ((await this.d.chain.inboxBalance()) < order.amountUnits) return false; // the delivery or refund has not reached the inbox yet
    if (!this.store.claim(order.id, "forward_state", null, "sending", now)) return false;
    try {
      const sent = await this.d.chain.sendToWallet(order.account, order.amountUnits);
      this.store.update(order.id, { forwardState: "sent", ...(needsRefundForward(order.direction, order.state) ? { state: refundForwarded(order.direction, order.state) } : {}) }, this.d.now());
      this.hop(order, order.direction === "onramp" ? "inbox_to_wallet" : "refund_inbox_to_wallet", { txHash: sent.txHash, amountUnits: order.amountUnits, detail: `to ${order.account}` });
      return true;
    } catch (e) {
      this.settleFailedSend(order, "forward_state", null, e, "sending USDC to the wallet");
      throw e;
    }
  }

  /** After a failed chain call: release the claim if nothing was sent; otherwise keep it and tell a person (never send twice on a guess). */
  private settleFailedSend(order: RampOrderRow, column: "forward_state" | "deposit_state", releaseTo: string | null, e: unknown, what: string): void {
    const now = this.d.now();
    if (e instanceof NotSent) {
      this.store.update(order.id, { [column === "forward_state" ? "forwardState" : "depositState"]: releaseTo }, now);
      return;
    }
    const message = `the call ${what} for ramp order ${order.id} failed after it may have been sent; check the chain before doing it again`;
    this.store.update(order.id, { alert: message }, now);
    this.hop(order, "send_unsure", { detail: what });
    this.d.alert(message);
  }

  // --- the inbox -----------------------------------------------------------------------------------------------------------

  /** Raises the alert when the inbox has held money for more than 15 minutes. Returns what it found. */
  async checkInbox(): Promise<{ balance: bigint; heldSince: number | null; alerted: boolean }> {
    const now = this.d.now();
    const balance = await this.d.chain.inboxBalance();
    if (balance === 0n) {
      if (this.store.nonzeroSince() !== null) this.store.setNonzeroSince(null);
      return { balance, heldSince: null, alerted: false };
    }
    let since = this.store.nonzeroSince();
    if (since === null) { since = now; this.store.setNonzeroSince(now); }
    const alerted = now - since >= INBOX_ALERT_AFTER_SECONDS;
    if (alerted) this.d.alert(`the ramp inbox has held ${formatUnits(balance)} USDC for ${Math.floor((now - since) / 60)} minutes`);
    return { balance, heldSince: since, alerted };
  }

  private require(orderId: string): RampOrderRow {
    const order = this.store.get(orderId);
    if (order === undefined) throw new RampServiceError("not_found", "no such ramp order");
    return order;
  }

  /** An order and its hops, for the app and for a person checking. */
  view(orderId: string): { order: RampOrderRow; hops: ReturnType<RampStore["hops"]> } {
    return { order: this.require(orderId), hops: this.store.hops(orderId) };
  }
}
