import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_VOICE_BYTES, MAX_VOICE_PER_DAY, m4aDurationMs } from "./voice.js";
import { Harness } from "./testSupport/harness.js";
import { TestWallet } from "./testSupport/wallet.js";

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const audioDir = join(dirname(fileURLToPath(import.meta.url)), "testSupport", "audio");
const tone = readFileSync(join(audioDir, "tone-1s.m4a"));
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function openSession(w: TestWallet): Promise<string> {
  const r = await h.post("/v1/session", w.fields(h, "session.open", "session"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token as string;
}

async function deployed(): Promise<TestWallet> {
  const w = await TestWallet.create(h);
  await h.deployAccount({ credentialId: w.credentialId.toString("hex"), publicKey: w.passkey.publicKey65.toString("hex") });
  return w;
}

async function upload(token: string, to: string, body: Buffer | string = tone, contentType = "audio/mp4") {
  const res = await h.app.inject({ method: "POST", url: `/v1/voice?to=${to}`, headers: { ...auth(token), "content-type": contentType }, payload: body });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

async function download(token: string | null, id: string) {
  const res = await h.app.inject({ method: "GET", url: `/v1/voice/${id}`, headers: token === null ? {} : auth(token) });
  return { status: res.statusCode, raw: res.rawPayload, headers: res.headers, body: res.statusCode >= 400 ? JSON.parse(res.body) : undefined };
}

/** A sender (deployed), a recipient, and a session each. */
async function pair() {
  const sender = await deployed();
  const recipient = await TestWallet.create(h);
  return { sender, recipient, senderToken: await openSession(sender), recipientToken: await openSession(recipient) };
}

describe("m4aDurationMs", () => {
  it("reads the length of a real m4a from its header", () => {
    const ms = m4aDurationMs(tone);
    assert.ok(ms !== null && ms >= 900 && ms <= 1300, `${ms}`);
  });

  it("refuses bytes that are not an m4a", () => {
    assert.equal(m4aDurationMs(Buffer.from("not audio at all")), null);
    assert.equal(m4aDurationMs(Buffer.alloc(0)), null);
    assert.equal(m4aDurationMs(Buffer.alloc(7)), null);
    assert.equal(m4aDurationMs(tone.subarray(0, 12)), null, "a truncated file");
    assert.equal(m4aDurationMs(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypjunk"), Buffer.alloc(12)])), null, "an ftyp with another brand");
  });

  it("does not run past a box that lies about its size", () => {
    const lie = Buffer.from(tone);
    lie.writeUInt32BE(0x7fffffff, 0);
    assert.equal(m4aDurationMs(lie), null);
  });
});

describe("POST /v1/voice", () => {
  it("stores a recording for another wallet and reports its length", async () => {
    h = new Harness();
    const { recipient, senderToken } = await pair();
    const r = await upload(senderToken, recipient.address);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.id, /^[0-9a-f]{32}$/);
    assert.equal(r.body.size, tone.length);
    assert.ok(r.body.durationMs >= 900 && r.body.durationMs <= 1300);
  });

  it("needs a session", async () => {
    h = new Harness();
    const { recipient } = await pair();
    const res = await h.app.inject({ method: "POST", url: `/v1/voice?to=${recipient.address}`, headers: { "content-type": "audio/mp4" }, payload: tone });
    assert.equal(res.statusCode, 401);
  });

  it("refuses anything that is not an m4a", async () => {
    h = new Harness();
    const { recipient, senderToken } = await pair();
    assert.equal((await upload(senderToken, recipient.address, Buffer.from("hello, not audio"))).status, 400);
    assert.equal((await upload(senderToken, recipient.address, Buffer.alloc(0))).status, 400);
    assert.equal((await upload(senderToken, recipient.address, JSON.stringify({ a: 1 }), "application/json")).status, 400);
    assert.equal((await upload(senderToken, recipient.address, tone, "audio/mpeg")).status, 400);
  });

  it("refuses a recording over 1 MB", async () => {
    h = new Harness();
    const { recipient, senderToken } = await pair();
    const big = Buffer.concat([tone, Buffer.alloc(MAX_VOICE_BYTES)]);
    const r = await upload(senderToken, recipient.address, big);
    assert.equal(r.status, 413);
  });

  it("refuses a recording over 60 seconds, by what the file says, not what the client says", async () => {
    h = new Harness();
    const { recipient, senderToken } = await pair();
    const long = readFileSync(join(audioDir, "tone-61s.m4a"));
    assert.ok(long.length < MAX_VOICE_BYTES, "small enough that only the length can refuse it");
    const r = await upload(senderToken, recipient.address, long);
    assert.equal(r.status, 400);
    assert.match(r.body.error.message, /60 seconds/);
  });

  it("refuses a note to yourself, a missing recipient and a bad recipient", async () => {
    h = new Harness();
    const { sender, senderToken } = await pair();
    assert.equal((await upload(senderToken, sender.address)).status, 400);
    assert.equal((await upload(senderToken, "")).status, 400);
    assert.equal((await upload(senderToken, "GNOTANADDRESS")).status, 400);
  });

  it("limits how many a wallet can send in a day", async () => {
    h = new Harness();
    const { recipient, senderToken } = await pair();
    for (let i = 0; i < MAX_VOICE_PER_DAY; i++) {
      h.clock.now += 3_000; // stay under the request rate; the day limit is a different one
      assert.equal((await upload(senderToken, recipient.address)).status, 200, `note ${i}`);
    }
    h.clock.now += 3_000;
    const r = await upload(senderToken, recipient.address);
    assert.equal(r.status, 429);
    assert.match(r.body.error.message, /today/);
  });
});

describe("GET /v1/voice/:id", () => {
  it("gives the exact bytes to the sender and to the recipient, and says it is not to be cached", async () => {
    h = new Harness();
    const { recipient, senderToken, recipientToken } = await pair();
    const { body } = await upload(senderToken, recipient.address);
    for (const token of [senderToken, recipientToken]) {
      const got = await download(token, body.id);
      assert.equal(got.status, 200);
      assert.deepEqual(Buffer.from(got.raw), tone);
      assert.equal(got.headers["content-type"], "audio/mp4");
      assert.match(String(got.headers["cache-control"]), /no-store/);
    }
  });

  it("is not found for a third wallet, exactly as for an id that does not exist", async () => {
    h = new Harness();
    const { recipient, senderToken } = await pair();
    const { body } = await upload(senderToken, recipient.address);
    const thirdToken = await openSession(await TestWallet.create(h));
    const stranger = await download(thirdToken, body.id);
    const missing = await download(thirdToken, "f".repeat(32));
    assert.equal(stranger.status, 404);
    assert.deepEqual(stranger.body, missing.body);
  });

  it("needs a live session, and a revoked one is refused", async () => {
    h = new Harness();
    const { recipient, senderToken, recipientToken } = await pair();
    const { body } = await upload(senderToken, recipient.address);
    assert.equal((await download(null, body.id)).status, 401);
    assert.equal((await download("0".repeat(64), body.id)).status, 401);
    await h.app.inject({ method: "DELETE", url: "/v1/session", headers: auth(recipientToken) });
    assert.equal((await download(recipientToken, body.id)).status, 401);
  });

  it("refuses a malformed id", async () => {
    h = new Harness();
    const { senderToken } = await pair();
    assert.equal((await download(senderToken, "xyz")).status, 400);
    assert.equal((await download(senderToken, "A".repeat(32))).status, 400);
  });
});

describe("a voice note on a hiy", () => {
  async function note(senderToken: string, to: string): Promise<string> {
    return (await upload(senderToken, to)).body.id as string;
  }

  it("rides on the hiy it was recorded for and is listed on both sides with its length", async () => {
    h = new Harness();
    const { sender, recipient, senderToken } = await pair();
    const voiceId = await note(senderToken, recipient.address);
    const r = await h.prepareAndSubmit({ from: sender.address, to: recipient.address, amount: "5000000", voiceId });
    assert.equal(r.submit.status, 200, JSON.stringify(r.submit.body));
    for (const account of [sender.address, recipient.address]) {
      const list = await h.get(`/v1/hiys?account=${account}`);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      assert.equal(list.body.hiys[0].voice.id, voiceId);
      assert.ok(list.body.hiys[0].voice.durationMs >= 900);
    }
  });

  it("is listed as no voice for a hiy without one", async () => {
    h = new Harness();
    const { sender, recipient } = await pair();
    await h.prepareAndSubmit({ from: sender.address, to: recipient.address, amount: "5000000" });
    const list = await h.get(`/v1/hiys?account=${sender.address}`);
    assert.equal(list.body.hiys[0].voice, null);
  });

  it("refuses a voice note that does not exist", async () => {
    h = new Harness();
    const { sender, recipient } = await pair();
    const p = await h.prepare({ from: sender.address, to: recipient.address, voiceId: "f".repeat(32) });
    assert.equal(p.reply.status, 404);
  });

  it("refuses a voice note recorded for someone else, or by someone else", async () => {
    h = new Harness();
    const { sender, recipient, senderToken, recipientToken } = await pair();
    const other = await TestWallet.create(h);
    const forOther = await note(senderToken, other.address);
    assert.equal((await h.prepare({ from: sender.address, to: recipient.address, voiceId: forOther })).reply.status, 403, "recorded for another recipient");
    const mine = await note(senderToken, recipient.address);
    const thief = await deployed();
    assert.equal((await h.prepare({ from: thief.address, to: recipient.address, voiceId: mine })).reply.status, 403, "recorded by another sender");
    const reverse = await note(recipientToken, sender.address);
    assert.equal((await h.prepare({ from: sender.address, to: recipient.address, voiceId: reverse })).reply.status, 403, "recorded the other way");
  });

  it("the same prepare with the same key returns the same answer, and with another voice note it is a conflict", async () => {
    h = new Harness();
    const { sender, recipient, senderToken } = await pair();
    const a = await note(senderToken, recipient.address);
    const b = await note(senderToken, recipient.address);
    const first = await h.prepare({ from: sender.address, to: recipient.address, voiceId: a, idempotencyKey: "same-key" });
    const again = await h.prepare({ from: sender.address, to: recipient.address, voiceId: a, idempotencyKey: "same-key" });
    assert.equal(again.reply.body.preparedId, first.reply.body.preparedId);
    const other = await h.prepare({ from: sender.address, to: recipient.address, voiceId: b, idempotencyKey: "same-key" });
    assert.equal(other.reply.status, 409);
  });
});
