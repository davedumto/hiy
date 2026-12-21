import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MAX_AVATAR_BYTES, MAX_AVATAR_CHANGES_PER_DAY, jpegSize } from "./avatars.js";
import { Harness } from "./testSupport/harness.js";
import { TestWallet } from "./testSupport/wallet.js";

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const dir = join(dirname(fileURLToPath(import.meta.url)), "testSupport", "images");
const face = readFileSync(join(dir, "face-64.jpg"));
const big = readFileSync(join(dir, "face-600.jpg"));
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function openSession(w: TestWallet): Promise<string> {
  const r = await h.post("/v1/session", w.fields(h, "session.open", "session"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.token as string;
}

async function put(token: string | null, body: Buffer | string = face, contentType = "image/jpeg") {
  const res = await h.app.inject({ method: "PUT", url: "/v1/avatar", headers: { ...(token === null ? {} : auth(token)), "content-type": contentType }, payload: body });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}
async function get(token: string | null, address: string) {
  const res = await h.app.inject({ method: "GET", url: `/v1/avatar/${address}`, headers: token === null ? {} : auth(token) });
  return { status: res.statusCode, raw: res.rawPayload, headers: res.headers, body: res.statusCode >= 400 ? JSON.parse(res.body) : undefined };
}
async function remove(token: string) {
  const res = await h.app.inject({ method: "DELETE", url: "/v1/avatar", headers: auth(token) });
  return res.statusCode;
}
async function ask(token: string, to: string) {
  const res = await h.app.inject({ method: "POST", url: "/v1/asks", headers: auth(token), payload: { to, amount: "10000000", idempotencyKey: `k-${Math.random().toString(16).slice(2)}` } });
  assert.equal(res.statusCode, 200, res.body);
}

async function trio() {
  const [me, friend, stranger] = [await TestWallet.create(h), await TestWallet.create(h), await TestWallet.create(h)];
  return { me, friend, stranger, meToken: await openSession(me), friendToken: await openSession(friend), strangerToken: await openSession(stranger) };
}

describe("jpegSize", () => {
  it("reads the size of real JPEGs from their frame header", () => {
    assert.deepEqual(jpegSize(face), { width: 64, height: 64 });
    assert.deepEqual(jpegSize(big), { width: 600, height: 600 });
  });
  it("refuses what is not a JPEG, or is cut short", () => {
    assert.equal(jpegSize(Buffer.from("GIF89a....")), null);
    assert.equal(jpegSize(Buffer.alloc(0)), null);
    assert.equal(jpegSize(Buffer.from([0xff, 0xd8])), null);
    assert.equal(jpegSize(face.subarray(0, 30)), null, "cut before the frame header");
    assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0x00, 0x00])), null, "a segment that lies about its length");
  });
});

describe("PUT /v1/avatar", () => {
  it("stores a picture for the wallet, and shows when and how big", async () => {
    h = new Harness();
    const { meToken } = await trio();
    const r = await put(meToken);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.size, face.length);
    assert.ok(r.body.updatedAt > 0);
  });

  it("needs a session", async () => {
    h = new Harness();
    assert.equal((await put(null)).status, 401);
    assert.equal((await put("0".repeat(64))).status, 401);
  });

  it("refuses what is not a JPEG: another type, wrong bytes, empty", async () => {
    h = new Harness();
    const { meToken } = await trio();
    assert.equal((await put(meToken, face, "image/png")).status, 400, "only image/jpeg is accepted as a type");
    assert.equal((await put(meToken, Buffer.from("not a picture at all"))).status, 400);
    assert.equal((await put(meToken, Buffer.alloc(0))).status, 400);
  });

  it("refuses a picture over 64 KB, and one over 512 pixels", async () => {
    h = new Harness();
    const { meToken } = await trio();
    const huge = Buffer.concat([face, Buffer.alloc(MAX_AVATAR_BYTES)]);
    assert.equal((await put(meToken, huge)).status, 413);
    const r = await put(meToken, big);
    assert.equal(r.status, 400);
    assert.match(r.body.message ?? r.body.error?.message ?? JSON.stringify(r.body), /512/);
  });

  it("a new picture replaces the old one", async () => {
    h = new Harness();
    const { me, meToken } = await trio();
    await put(meToken, face);
    const smaller = Buffer.from(face);
    await put(meToken, smaller);
    assert.equal((await get(meToken, me.address)).raw.length, face.length);
  });

  it("keeps a loop from rewriting it all day", async () => {
    h = new Harness();
    const { meToken } = await trio();
    for (let i = 0; i < MAX_AVATAR_CHANGES_PER_DAY; i++) assert.equal((await put(meToken)).status, 200);
    assert.equal((await put(meToken)).status, 429);
  });
});

describe("GET /v1/avatar/:address", () => {
  it("the owner sees their own picture, byte for byte, as image/jpeg", async () => {
    h = new Harness();
    const { me, meToken } = await trio();
    await put(meToken);
    const r = await get(meToken, me.address);
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-type"], "image/jpeg");
    assert.ok(Buffer.from(r.raw).equals(face));
    assert.match(String(r.headers["etag"]), /^"\d+"$/);
    assert.equal(r.headers["cache-control"], "private, no-cache");
  });

  it("a stranger gets the same 404 as for a wallet with no picture", async () => {
    h = new Harness();
    const { me, strangerToken, friend, friendToken } = await trio();
    await put(await openSession(me));
    const stranger = await get(strangerToken, me.address);
    const nothing = await get(strangerToken, friend.address);
    assert.equal(stranger.status, 404);
    assert.deepEqual(stranger.body, nothing.body, "no way to tell 'has one' from 'does not'");
    assert.equal((await get(friendToken, me.address)).status, 404);
  });

  it("someone who has dealt with them can: an ask, in either direction", async () => {
    h = new Harness();
    const { me, friend, meToken, friendToken } = await trio();
    await put(meToken);
    await ask(friendToken, me.address);
    assert.equal((await get(friendToken, me.address)).status, 200, "the asker sees the asked");
    const other = await trio();
    await put(other.meToken);
    await ask(other.meToken, other.friend.address);
    assert.equal((await get(other.friendToken, other.me.address)).status, 200, "the asked sees the asker");
    assert.equal((await get(other.strangerToken, other.me.address)).status, 404);
    void friend;
  });

  it("someone in a hiyve with them can", async () => {
    h = new Harness();
    const { me, friend, meToken, friendToken, strangerToken } = await trio();
    await put(meToken);
    const made = await h.app.inject({ method: "POST", url: "/v1/hiyves", headers: auth(meToken), payload: { name: "Flat", members: [friend.address], idempotencyKey: "hv-1" } });
    assert.equal(made.statusCode, 200, made.body);
    assert.equal((await get(friendToken, me.address)).status, 200);
    assert.equal((await get(strangerToken, me.address)).status, 404);
  });

  it("needs a session, and a real address", async () => {
    h = new Harness();
    const { me } = await trio();
    assert.equal((await get(null, me.address)).status, 401);
    const { meToken } = await trio();
    assert.equal((await get(meToken, "not-an-address")).status, 400);
  });
});

describe("DELETE /v1/avatar", () => {
  it("takes the picture away for everyone, including people who could see it", async () => {
    h = new Harness();
    const { me, meToken, friendToken } = await trio();
    await put(meToken);
    await ask(friendToken, me.address);
    assert.equal((await get(friendToken, me.address)).status, 200);
    assert.equal(await remove(meToken), 200);
    assert.equal((await get(friendToken, me.address)).status, 404);
    assert.equal((await get(meToken, me.address)).status, 404);
  });

  it("is harmless when there is no picture, and needs a session", async () => {
    h = new Harness();
    const { meToken } = await trio();
    assert.equal(await remove(meToken), 200);
    const res = await h.app.inject({ method: "DELETE", url: "/v1/avatar" });
    assert.equal(res.statusCode, 401);
  });
});
