import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "./errors.js";
import { RateLimiter, enforceLimit } from "./rateLimit.js";

describe("RateLimiter", () => {
  it("allows up to the limit and then blocks until the window ends", () => {
    let t = 1_000;
    const l = new RateLimiter(3, 10_000, () => t);
    for (let i = 0; i < 3; i++) assert.equal(l.hit("a").allowed, true);
    const blocked = l.hit("a");
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterSeconds, 10);
    t += 4_000;
    assert.equal(l.hit("a").retryAfterSeconds, 6);
    t += 6_000; // exactly the window length
    assert.equal(l.hit("a").allowed, true);
  });

  it("counts keys separately", () => {
    const l = new RateLimiter(1, 1_000, () => 0);
    assert.equal(l.hit("a").allowed, true);
    assert.equal(l.hit("b").allowed, true);
    assert.equal(l.hit("a").allowed, false);
  });

  it("rounds Retry-After up and never reports less than one second", () => {
    let t = 0;
    const l = new RateLimiter(1, 1_500, () => t);
    l.hit("a");
    t = 1_499;
    assert.equal(l.hit("a").retryAfterSeconds, 1);
    t = 100;
    assert.equal(l.hit("a").retryAfterSeconds, 2);
  });

  it("rejects a nonsensical configuration", () => {
    assert.throws(() => new RateLimiter(0, 1000), RangeError);
    assert.throws(() => new RateLimiter(1.5, 1000), RangeError);
    assert.throws(() => new RateLimiter(1, 0), RangeError);
  });

  it("prunes finished windows once the table is large", () => {
    let t = 0;
    const l = new RateLimiter(1, 1_000, () => t);
    for (let i = 0; i < 10_001; i++) l.hit(`k${i}`);
    t = 5_000;
    l.hit("fresh");
    assert.ok((l as unknown as { windows: Map<string, unknown> }).windows.size < 10, "old windows are dropped");
  });
});

describe("enforceLimit", () => {
  it("throws rate_limited with a Retry-After header", () => {
    const l = new RateLimiter(1, 30_000, () => 0);
    enforceLimit(l, "a", "client");
    assert.throws(
      () => enforceLimit(l, "a", "account"),
      (e: unknown) => e instanceof ApiError && e.code === "rate_limited" && e.status === 429 && e.headers["Retry-After"] === "30" && /account/.test(e.message),
    );
  });
});
