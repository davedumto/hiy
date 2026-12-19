/**
 * The refund job (D-040): every interval, find the drops the relay holds as open whose 24 hours are up, and submit the
 * refund. Idempotent: one refund per drop however often, or however concurrently, it runs (a lock per drop, the refund
 * hash stored before the result, the contract's own `NotOpen` as the last word). A relayer or network failure leaves
 * the drop open for the next run, so an outage only delays the refund.
 */
import type { DropService } from "./drops.js";
import { ApiError } from "./errors.js";
import type { Store } from "./store.js";

const BATCH = 50;

export interface RefundSummary {
  considered: number;
  refunded: number;
  pending: number;
  alreadySettled: number;
  notDue: number;
  failed: number;
}

export class RefundJob {
  private running: Promise<RefundSummary> | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly drops: DropService,
    private readonly store: Store,
    private readonly now: () => number,
    private readonly log: (entry: Record<string, unknown>, message: string) => void,
  ) {}

  /** One pass. A pass already running is joined, not duplicated. */
  runOnce(): Promise<RefundSummary> {
    this.running ??= this.pass().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce().catch((e: unknown) => this.log({ err: String(e) }, "refund job pass failed")), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async pass(): Promise<RefundSummary> {
    const due = this.store.openDropsExpiredBy(Math.floor(this.now() / 1000), BATCH);
    const summary: RefundSummary = { considered: due.length, refunded: 0, pending: 0, alreadySettled: 0, notDue: 0, failed: 0 };
    for (const drop of due) {
      try {
        const outcome = await this.drops.tryRefund(drop.dropId);
        if (outcome.result === "refunded") summary.refunded += 1;
        else if (outcome.result === "pending") summary.pending += 1;
        else if (outcome.result === "not_expired") summary.notDue += 1;
        else summary.alreadySettled += 1;
      } catch (e) {
        summary.failed += 1;
        // Public data only: the drop id and the error's code, never a key.
        this.log({ dropId: drop.dropId, code: e instanceof ApiError ? e.code : "error" }, "refund attempt failed; will retry on the next pass");
      }
    }
    if (summary.considered > 0) this.log({ refundJob: summary }, "refund job pass");
    return summary;
  }
}
