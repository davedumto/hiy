import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INT64_MAX, ONE_USDC, formatUnits, parseUnits } from "./usdc.js";

describe("formatUnits", () => {
  it("formats zero", () => assert.equal(formatUnits(0n), "0.0000000"));
  it("formats one base unit", () => assert.equal(formatUnits(1n), "0.0000001"));
  it("formats $50 as in SPEC 4.1", () => assert.equal(formatUnits(500000000n), "50.0000000"));
  it("formats a value with a leading-zero fraction", () => assert.equal(formatUnits(10_000_001n), "1.0000001"));
  it("formats Int64 max without losing precision", () =>
    assert.equal(formatUnits(INT64_MAX), "922337203685.4775807"));
  it("rejects negative amounts", () => assert.throws(() => formatUnits(-1n), RangeError));
  it("rejects amounts above Int64", () => assert.throws(() => formatUnits(INT64_MAX + 1n), RangeError));
});

describe("parseUnits", () => {
  it("parses a whole number", () => assert.equal(parseUnits("50"), 50n * ONE_USDC));
  it("parses 7 decimals", () => assert.equal(parseUnits("0.0000001"), 1n));
  it("pads short fractions", () => assert.equal(parseUnits("1.5"), 15_000_000n));
  it("round-trips with formatUnits", () => {
    for (const v of [0n, 1n, 9_999_999n, 10_000_000n, 123_456_789_012n, INT64_MAX]) {
      assert.equal(parseUnits(formatUnits(v)), v);
    }
  });
  it("rejects more than 7 decimals", () => assert.throws(() => parseUnits("1.00000001"), SyntaxError));
  it("rejects negatives, exponents, blanks and junk", () => {
    for (const bad of ["-1", "1e3", "", ".5", "1.", "abc", "1,000", " 1"]) {
      assert.throws(() => parseUnits(bad), SyntaxError, bad);
    }
  });
  it("rejects values above Int64", () => assert.throws(() => parseUnits("922337203686"), RangeError));
});
