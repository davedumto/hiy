import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PICTURE_MAX_BYTES, PICTURE_MAX_SOURCE_BYTES, PictureError, checkChosen, firstThatFits, squareCrop } from "../src/wallet/picture.ts";

const failure = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return e instanceof PictureError ? e.failure : "other"; } };

describe("the profile picture made in the browser", () => {
  it("crops the middle square of a wide picture and shrinks it to 256", () => {
    assert.deepEqual(squareCrop(1000, 600), { sx: 200, sy: 0, edge: 600, target: 256 });
  });
  it("crops the middle square of a tall picture", () => {
    assert.deepEqual(squareCrop(600, 1001), { sx: 0, sy: 200, edge: 600, target: 256 });
  });
  it("never enlarges a small picture", () => {
    assert.deepEqual(squareCrop(64, 64), { sx: 0, sy: 0, edge: 64, target: 64 });
    assert.equal(squareCrop(300, 100).target, 100);
  });
  it("refuses a picture with no size", () => {
    assert.equal(failure(() => squareCrop(0, 10)), "unreadable");
    assert.equal(failure(() => squareCrop(10, Number.NaN)), "unreadable");
  });

  it("takes the best quality that fits in 64 KB", async () => {
    const asked: number[] = [];
    const sizes: Record<number, number> = { 0.85: PICTURE_MAX_BYTES + 1, 0.7: PICTURE_MAX_BYTES, 0.55: 10, 0.4: 5 };
    const got = await firstThatFits(async (q) => { asked.push(q); return new Uint8Array(sizes[q]!); });
    assert.equal(got.length, PICTURE_MAX_BYTES);
    assert.deepEqual(asked, [0.85, 0.7]);
  });
  it("skips an encoder that gave nothing, and throws when no quality fits", async () => {
    const got = await firstThatFits(async (q) => (q === 0.85 ? null : q === 0.7 ? new Uint8Array(0) : new Uint8Array(3)));
    assert.equal(got.length, 3);
    await assert.rejects(() => firstThatFits(async () => new Uint8Array(PICTURE_MAX_BYTES + 1)), (e: PictureError) => e.failure === "wontFit");
  });

  it("only picture files, and not an enormous one, may be chosen", () => {
    assert.equal(failure(() => checkChosen({ type: "image/png", size: 10 })), null);
    assert.equal(failure(() => checkChosen({ type: "image/heic", size: PICTURE_MAX_SOURCE_BYTES })), null);
    assert.equal(failure(() => checkChosen({ type: "application/pdf", size: 10 })), "notPicture");
    assert.equal(failure(() => checkChosen({ type: "", size: 10 })), "notPicture");
    assert.equal(failure(() => checkChosen({ type: "image/jpeg", size: PICTURE_MAX_SOURCE_BYTES + 1 })), "tooLarge");
  });
});
