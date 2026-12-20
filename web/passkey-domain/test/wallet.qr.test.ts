import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { MAX_QR_BYTES, formatBits, qrMatrix, qrPath } from "../src/wallet/qr.ts";

const ADDRESS = "CDRSFLDLYM2GGJM7MQ5T5D6MG2QJ6QVQQPJSDAVJ524J3PPTAR2Y6VJL";
const picture = (m: boolean[][]): string => m.map((r) => r.map((b) => (b ? "1" : "0")).join("")).join(",");
const digest = (text: string): string => createHash("sha256").update(picture(qrMatrix(text))).digest("hex");

describe("qr code", () => {
  it("a wallet address is a version 4 code, 33 modules a side", () => {
    const m = qrMatrix(ADDRESS);
    assert.equal(m.length, 33);
    assert.ok(m.every((row) => row.length === 33));
  });

  it("the size grows with the text: 21, 25, 29, 33, 37, 41", () => {
    const side = (bytes: number): number => qrMatrix("a".repeat(bytes)).length;
    assert.deepEqual([1, 14, 15, 26, 27, 42, 43, 62, 63, 84, 85, MAX_QR_BYTES].map(side), [21, 21, 25, 25, 29, 29, 33, 33, 37, 37, 41, 41]);
  });

  it("text over the largest size is refused, not drawn wrong", () => {
    assert.throws(() => qrMatrix("a".repeat(MAX_QR_BYTES + 1)), RangeError);
  });

  it("has the three finder squares, the timing lines and the always-dark module", () => {
    const m = qrMatrix(ADDRESS);
    const n = m.length;
    for (const [r, c] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
      for (let i = 0; i < 7; i++) {
        assert.ok(m[r]![c + i] && m[r + 6]![c + i] && m[r + i]![c] && m[r + i]![c + 6], "outer ring");
      }
      assert.ok(m[r + 3]![c + 3], "centre");
      assert.ok(!m[r + 1]![c + 1] && !m[r + 1]![c + 5], "light ring");
    }
    for (let i = 8; i < n - 8; i++) {
      assert.equal(m[6]![i], i % 2 === 0);
      assert.equal(m[i]![6], i % 2 === 0);
    }
    assert.ok(m[n - 8]![8]);
  });

  it("the format bits are the standard ones for level M (mask 0 is 0x5412)", () => {
    assert.equal(formatBits(0), 0x5412);
    assert.equal(formatBits(1), 0b101000100100101);
    assert.equal(formatBits(5), 0b100000011001110);
    assert.equal(formatBits(7), 0b100101010100000);
  });

  it("is the same for the same text and different for different text", () => {
    assert.equal(picture(qrMatrix(ADDRESS)), picture(qrMatrix(ADDRESS)));
    assert.notEqual(picture(qrMatrix(ADDRESS)), picture(qrMatrix(ADDRESS.slice(0, -1) + "K")));
  });

  // These three were read back by macOS's own QR reader (CIDetector) when they were written: the text came back exactly.
  // The digests keep the encoder from drifting; change them only after reading the new codes back the same way.
  it("keeps the codes that were read back by a real decoder", () => {
    assert.equal(digest("hello"), "c853cb94f73210f1d00752ced651ea2bae376149dd9b120f948c5f07571d3a48");
    assert.equal(digest(ADDRESS), "85e2dca372bfa59ef874cdde5e9d774e1f555f666109aa6a634f6a703c359414");
    assert.equal(digest("https://hiy-passkey.vercel.app/@dumto"), "29897b4648e1dde5d145d834fac6aec04ef55f8d66cbfa56967e7aef1229634f");
  });

  it("draws one path of 1x1 squares, one per dark module", () => {
    const m = qrMatrix("hello");
    const dark = m.flat().filter(Boolean).length;
    const path = qrPath(m);
    assert.equal(path.split("M").length - 1, dark);
    assert.ok(path.startsWith("M"));
  });
});
