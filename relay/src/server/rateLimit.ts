import { ApiError } from "./errors.js";

/**
 * Fixed-window rate limiter. In memory, so limits reset when the relay restarts and are per process:
 * enough for one relay in front of testnet, not a replacement for an edge limiter in production.
 */
export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the window ends. Only meaningful when `allowed` is false. */
  retryAfterSeconds: number;
}

export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private static readonly PRUNE_ABOVE = 10_000;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("rate limit must be a positive integer");
    if (!Number.isInteger(windowMs) || windowMs < 1) throw new RangeError("rate limit window must be a positive integer");
  }

  /** Counts one request for `key` and says whether it is within the limit. */
  hit(key: string): RateLimitResult {
    const t = this.now();
    if (this.windows.size > RateLimiter.PRUNE_ABOVE) this.prune(t);
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      w = { start: t, count: 0 };
      this.windows.set(key, w);
    }
    w.count += 1;
    if (w.count <= this.limit) return { allowed: true, retryAfterSeconds: 0 };
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000)) };
  }

  private prune(t: number): void {
    for (const [key, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(key);
  }
}

/** Counts one request and throws `rate_limited` (with `Retry-After`) when `key` is over the limit. */
export function enforceLimit(limiter: RateLimiter, key: string, what: "client" | "account"): void {
  const r = limiter.hit(key);
  if (!r.allowed) {
    throw new ApiError("rate_limited", `too many requests for this ${what}; retry in ${r.retryAfterSeconds} seconds`, {
      headers: { "Retry-After": String(r.retryAfterSeconds) },
    });
  }
}
