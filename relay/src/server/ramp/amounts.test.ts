import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AmountError, decimalText, jsonNumberFor, plainDecimal, unitsFrom } from "./amounts.js";

describe("amounts at the edge of the ramp layer", () => {
  it("reads Linq's JSON numbers as the text they were printed as", () => {
    assert.equal(decimalText(50, "x"), "50");
    assert.equal(decimalText(50.0, "x"), "50");
    assert.equal(decimalText(1.22, "x"), "1.22");
    assert.equal(decimalText(82750.0, "x"), "82750");
    assert.equal(decimalText(1e-7, "x"), "0.0000001");
    assert.equal(decimalText("1655.00", "x"), "1655.00");
  });

  it("turns a stablecoin amount into base units without arithmetic on floats", () => {
    assert.equal(unitsFrom(1.22, "x"), 12_200_000n);
    assert.equal(unitsFrom(50.0, "x"), 500_000_000n);
    assert.equal(unitsFrom(0.0000001, "x"), 1n);
    assert.equal(unitsFrom("1.5000000000", "x"), 15_000_000n, "trailing zeros past seven places are not more precision");
    assert.throws(() => unitsFrom(0.1 + 0.2, "x"), /more than 7 decimal places/, "a float sum is not repaired: 0.30000000000000004 has too many places");
  });

  it("refuses what is not an amount", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "abc", "1,5", "", null, undefined, {}, "1e3", "0x10"]) {
      assert.throws(() => unitsFrom(bad, "x"), AmountError, String(bad));
    }
    assert.throws(() => unitsFrom("1.23456789", "x"), /more than 7 decimal places/);
  });

  it("keeps naira and rates as clean text", () => {
    assert.equal(plainDecimal(1655.0, "rate"), "1655");
    assert.equal(plainDecimal(1356.15, "rate"), "1356.15");
    assert.equal(plainDecimal("82750.00", "x"), "82750.00");
    assert.throws(() => plainDecimal(-5, "x"), AmountError);
  });

  it("sends base units as the JSON number that prints back to the same amount", () => {
    for (const units of [1n, 10_000_000n, 12_200_000n, 15_000_000n, 50_000_000n, 1_234_567n, 499_999_999n, 99_999_999_999n]) {
      const number = jsonNumberFor(units);
      assert.equal(unitsFrom(number, "x"), units, String(units));
    }
    assert.equal(jsonNumberFor(15_000_000n), 1.5);
    assert.equal(jsonNumberFor(10_000_000n), 1);
  });
});
