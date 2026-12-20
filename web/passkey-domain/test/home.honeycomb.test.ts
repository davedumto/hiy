import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hexPoints, layout, rowsFor } from "../src/home/honeycomb.ts";

describe("honeycomb rows", () => {
  it("one to three share a row, up to six use two, nine three, twelve four", () => {
    assert.deepEqual(rowsFor(1), [1]);
    assert.deepEqual(rowsFor(2), [2]);
    assert.deepEqual(rowsFor(3), [3]);
    assert.deepEqual(rowsFor(4), [2, 2]);
    assert.deepEqual(rowsFor(5), [3, 2]);
    assert.deepEqual(rowsFor(6), [3, 3]);
    assert.deepEqual(rowsFor(7), [3, 2, 2]);
    assert.deepEqual(rowsFor(9), [3, 3, 3]);
    assert.deepEqual(rowsFor(12), [3, 3, 3, 3]);
  });
  it("every count keeps all its cells, none more than twelve, and nothing for zero or nonsense", () => {
    for (let n = 1; n <= 12; n++) assert.equal(rowsFor(n).reduce((a, b) => a + b, 0), n);
    assert.equal(rowsFor(40).reduce((a, b) => a + b, 0), 12);
    assert.deepEqual(rowsFor(0), []);
    assert.deepEqual(rowsFor(-1), []);
    assert.deepEqual(rowsFor(2.5), []);
  });
  it("the fuller row is never below a thinner one", () => {
    for (let n = 1; n <= 12; n++) { const r = rowsFor(n); for (let i = 1; i < r.length; i++) assert.ok(r[i]! <= r[i - 1]!, String(n)); }
  });
});

describe("honeycomb geometry", () => {
  it("has one centre per person and no two overlap", () => {
    for (let n = 1; n <= 12; n++) {
      const { cells } = layout(n);
      assert.equal(cells.length, n);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const d = Math.hypot(cells[i]!.x - cells[j]!.x, cells[i]!.y - cells[j]!.y);
        assert.ok(d >= Math.sqrt(3) - 1e-9, `${n}: ${i},${j}`);
      }
    }
  });
  it("fits inside its own width and height", () => {
    for (let n = 1; n <= 12; n++) {
      const { cells, width, height } = layout(n);
      for (const c of cells) assert.ok(c.x - Math.sqrt(3) / 2 >= -1e-9 && c.x + Math.sqrt(3) / 2 <= width + 1e-9 && c.y - 1 >= -1e-9 && c.y + 1 <= height + 1e-9);
    }
  });
  it("a hexagon has six corners", () => assert.equal(hexPoints(0, 0, 10).split(" ").length, 6));
});
