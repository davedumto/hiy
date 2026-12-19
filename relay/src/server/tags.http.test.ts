import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { generateSoftwarePasskey } from "../smartAccount.js";
import { RESERVED_TAGS, TAG_CHANGE_INTERVAL_SECONDS, TAG_LOCK_SECONDS } from "./tags.js";
import { Harness } from "./testSupport/harness.js";
import { TestWallet } from "./testSupport/wallet.js";

let h: Harness;
afterEach(async () => { await h.close(); });

const DAY = 24 * 3600;
const advance = (days: number): void => { h.clock.now += days * DAY * 1000; };
const reserve = (w: TestWallet, tag: string, o = {}, extra = {}) => h.post("/v1/tags/reserve", w.body(h, "tag.reserve", tag, o), extra);
const change = (w: TestWallet, tag: string, o = {}, extra = {}) => h.post("/v1/tags/change", w.body(h, "tag.change", tag, o), extra);

describe("POST /v1/tags/reserve", () => {
  it("gives a wallet a tag, signed with its own key, without the wallet being deployed", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    const r = await reserve(w, "Kemi_01");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { tag: "kemi_01", address: w.address });
    assert.equal(h.store.getTagOf(w.address)?.tag, "kemi_01");
  });

  it("accepts a leading @ and any case, and stores the tag lower case", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    assert.equal((await reserve(w, "@AMA")).body.tag, "ama");
  });

  it("uses the key the relay stored when the wallet was deployed", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    await h.deployAccount({ credentialId: w.credentialId.toString("hex"), publicKey: w.passkey.publicKey65.toString("hex") });
    assert.equal((await reserve(w, "deployed")).status, 200);
  });

  it("refuses a tag that is taken, whatever its case", async () => {
    h = new Harness();
    const a = await TestWallet.create(h);
    const b = await TestWallet.create(h);
    assert.equal((await reserve(a, "ama")).status, 200);
    const r = await reserve(b, "AMA");
    assert.equal(r.status, 409);
    assert.match(r.body.error.message, /taken/);
  });

  for (const word of RESERVED_TAGS) {
    it(`refuses the reserved word ${word}`, async () => {
      h = new Harness();
      const r = await reserve(await TestWallet.create(h), word);
      assert.equal(r.status, 403);
      assert.match(r.body.error.message, /reserved/);
    });
  }

  it("refuses the reserved words in capitals and with an @", async () => {
    h = new Harness();
    assert.equal((await reserve(await TestWallet.create(h), "@Admin")).status, 403);
  });

  for (const bad of ["ab", "a".repeat(21), "has space", "dash-ed", "émile", "dot.s", "", "@"]) {
    it(`refuses the shape ${JSON.stringify(bad)}`, async () => {
      h = new Harness();
      const r = await reserve(await TestWallet.create(h), bad);
      assert.ok(r.status === 400 || r.status === 403, `status ${r.status}`);
    });
  }

  it("accepts the shortest and the longest tag", async () => {
    h = new Harness();
    assert.equal((await reserve(await TestWallet.create(h), "abc")).status, 200);
    assert.equal((await reserve(await TestWallet.create(h), "a".repeat(20))).status, 200);
    assert.equal((await reserve(await TestWallet.create(h), "A_1_b_2")).status, 200);
  });

  it("refuses a second tag for the same wallet: it must change", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    assert.equal((await reserve(w, "first")).status, 200);
    const r = await reserve(w, "second");
    assert.equal(r.status, 409);
    assert.match(r.body.error.message, /change/);
  });

  describe("the signature", () => {
    it("refuses a signature that was altered", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      const body = w.body(h, "tag.reserve", "ama") as { assertion: { signature: string } };
      const sig = Buffer.from(body.assertion.signature, "base64");
      sig[10] = sig[10]! ^ 0xff;
      body.assertion.signature = sig.toString("base64");
      const r = await h.post("/v1/tags/reserve", body);
      assert.equal(r.status, 403);
      assert.equal(h.store.getTag("ama"), undefined);
    });

    it("refuses a signature made by another key for this address", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      const thief = generateSoftwarePasskey();
      const r = await reserve(w, "ama", { signWith: thief.privateKey });
      assert.equal(r.status, 403);
    });

    it("refuses a request whose key does not make the address (a signature for a different address)", async () => {
      h = new Harness();
      const victim = await TestWallet.create(h);
      const thief = await TestWallet.create(h);
      const body = { ...thief.body(h, "tag.reserve", "ama"), address: victim.address };
      const r = await h.post("/v1/tags/reserve", body);
      assert.equal(r.status, 403);
      assert.equal(h.store.getTagOf(victim.address), undefined);
    });

    it("refuses a signature for the other wallet's address, even with the right key", async () => {
      h = new Harness();
      const a = await TestWallet.create(h);
      const b = await TestWallet.create(h);
      const r = await reserve(a, "ama", { signAs: { address: b.address } });
      assert.equal(r.status, 403);
    });

    it("refuses a signature for a different tag", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      const r = await reserve(w, "ama", { signAs: { subject: "bola" } });
      assert.equal(r.status, 403);
    });

    it("refuses a signature for another action: a reserve cannot be used to change", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      assert.equal((await reserve(w, "ama")).status, 200);
      const r = await change(w, "bola", { signAs: { action: "tag.reserve" } });
      assert.equal(r.status, 403);
      assert.equal(h.store.getTagOf(w.address)?.tag, "ama");
    });

    it("refuses an assertion that is not webauthn.get", async () => {
      h = new Harness();
      assert.equal((await reserve(await TestWallet.create(h), "ama", { clientDataType: "webauthn.create" })).status, 403);
    });

    it("refuses a signature without user verification (Touch ID)", async () => {
      h = new Harness();
      assert.equal((await reserve(await TestWallet.create(h), "ama", { flags: 0x01 })).status, 403);
    });

    it("refuses a replayed nonce, even for the same tag", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      const body = w.body(h, "tag.reserve", "ama");
      assert.equal((await h.post("/v1/tags/reserve", body)).status, 200);
      const again = await h.post("/v1/tags/reserve", body);
      assert.equal(again.status, 409);
    });

    it("keeps a nonce used even when the request then failed", async () => {
      h = new Harness();
      const a = await TestWallet.create(h);
      const b = await TestWallet.create(h);
      assert.equal((await reserve(a, "ama")).status, 200);
      const body = b.body(h, "tag.reserve", "ama");
      assert.equal((await h.post("/v1/tags/reserve", body)).status, 409);
      assert.equal((await h.post("/v1/tags/reserve", body)).status, 409, "same answer, no second try with the same signature");
    });

    it("refuses an expired request and one that lasts too long", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      assert.equal((await reserve(w, "ama", { lifetime: -1 })).status, 410);
      assert.equal((await reserve(w, "ama", { lifetime: 301 })).status, 400);
      assert.equal((await reserve(w, "ama", { lifetime: 300 })).status, 200);
    });

    it("refuses a body with a field it does not know and one with a bad key", async () => {
      h = new Harness();
      const w = await TestWallet.create(h);
      assert.equal((await h.post("/v1/tags/reserve", { ...w.body(h, "tag.reserve", "ama"), extra: 1 })).status, 400);
      assert.equal((await h.post("/v1/tags/reserve", { ...w.body(h, "tag.reserve", "ama"), publicKey: "04" })).status, 400);
    });
  });

  it("limits how often a client can write tags", async () => {
    h = new Harness({ env: { TAG_WRITE_PER_IP: "3" } });
    for (let i = 0; i < 3; i++) assert.equal((await reserve(await TestWallet.create(h), `user_${i}`)).status, 200);
    const r = await reserve(await TestWallet.create(h), "user_9");
    assert.equal(r.status, 429);
    assert.ok(r.headers["retry-after"]);
    assert.equal((await reserve(await TestWallet.create(h), "other", {}, { remoteAddress: "10.0.0.9" })).status, 200, "another client is not limited");
  });
});

describe("GET /v1/tags/:tag and GET /v1/tags?address=", () => {
  it("finds a wallet by its exact tag, with or without @ and in any case", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    await reserve(w, "kemi");
    for (const q of ["kemi", "KEMI", "%40Kemi"]) {
      const r = await h.get(`/v1/tags/${q}`);
      assert.equal(r.status, 200, q);
      assert.deepEqual(r.body, { tag: "kemi", address: w.address });
    }
  });

  it("answers 404 for a tag nobody has, and 400 for something that is not a tag", async () => {
    h = new Harness();
    assert.equal((await h.get("/v1/tags/nobody")).status, 404);
    assert.equal((await h.get("/v1/tags/no")).status, 400);
    assert.equal((await h.get("/v1/tags/has%20space")).status, 400);
  });

  it("is exact only: a prefix finds nothing and there is no listing", async () => {
    h = new Harness();
    await reserve(await TestWallet.create(h), "kemi");
    assert.equal((await h.get("/v1/tags/kem")).status, 404);
    assert.equal((await h.get("/v1/tags/kemi_")).status, 404);
    assert.equal((await h.get("/v1/tags/k*")).status, 400);
    assert.equal((await h.get("/v1/tags")).status, 400, "no address, no list");
  });

  it("limits lookups per client so the directory cannot be walked", async () => {
    h = new Harness({ env: { TAG_LOOKUP_PER_IP: "3" } });
    for (let i = 0; i < 3; i++) assert.equal((await h.get(`/v1/tags/guess_${i}`)).status, 404);
    const r = await h.get("/v1/tags/guess_9");
    assert.equal(r.status, 429);
    assert.equal((await h.get("/v1/tags/guess_9", { remoteAddress: "10.0.0.7" })).status, 404);
  });

  it("tells a wallet its own tag, or null", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    assert.deepEqual((await h.get(`/v1/tags?address=${w.address}`)).body, { tag: null });
    await reserve(w, "mine");
    assert.deepEqual((await h.get(`/v1/tags?address=${w.address}`)).body, { tag: "mine" });
    assert.equal((await h.get("/v1/tags?address=nope")).status, 400);
  });
});

describe("POST /v1/tags/change", () => {
  it("changes a tag once, locks the old one and frees the new one's owner slot", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    await reserve(w, "first");
    const r = await change(w, "second");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(h.store.getTagOf(w.address)?.tag, "second");
    assert.equal((await h.get("/v1/tags/first")).status, 404, "the old tag points nowhere");
    assert.equal((await h.get("/v1/tags/second")).body.address, w.address);
  });

  it("needs a tag to change", async () => {
    h = new Harness();
    assert.equal((await change(await TestWallet.create(h), "second")).status, 404);
  });

  it("refuses the tag the wallet already has", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    await reserve(w, "same");
    assert.equal((await change(w, "same")).status, 400);
  });

  it("refuses a second change inside 30 days and allows it on the 30th day", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    await reserve(w, "one");
    assert.equal((await change(w, "two")).status, 200);
    advance(29);
    const early = await change(w, "three");
    assert.equal(early.status, 409);
    assert.match(early.body.error.message, /30 days/);
    advance(1);
    assert.equal((await change(w, "three")).status, 200);
    assert.equal(h.store.getTagOf(w.address)?.tag, "three");
  });

  it("does not count the first reserve as a change", async () => {
    h = new Harness();
    const w = await TestWallet.create(h);
    await reserve(w, "one");
    assert.equal((await change(w, "two")).status, 200, "the first change is allowed at once");
  });

  it("locks a released tag for 30 days for everyone, then frees it", async () => {
    h = new Harness();
    const a = await TestWallet.create(h);
    const b = await TestWallet.create(h);
    await reserve(a, "gold");
    await change(a, "silver");
    const early = await reserve(b, "gold");
    assert.equal(early.status, 409);
    assert.match(early.body.error.message, /given up/);
    advance(TAG_LOCK_SECONDS / DAY - 1);
    assert.equal((await reserve(b, "gold")).status, 409);
    advance(1);
    assert.equal((await reserve(b, "gold")).status, 200, "free again after 30 days");
    assert.equal(h.store.tagLockedUntil("gold", Math.floor(h.clock.now / 1000)), 0);
  });

  it("does not let the person who gave a tag up take it straight back", async () => {
    h = new Harness();
    const a = await TestWallet.create(h);
    await reserve(a, "gold");
    await change(a, "silver");
    advance(TAG_CHANGE_INTERVAL_SECONDS / DAY);
    assert.equal((await change(a, "gold")).status, 200, "after 30 days the lock has passed for everyone, including them");
  });

  it("refuses a taken tag and a reserved one, and keeps the old tag", async () => {
    h = new Harness();
    const a = await TestWallet.create(h);
    const b = await TestWallet.create(h);
    await reserve(a, "alpha");
    await reserve(b, "beta");
    assert.equal((await change(a, "beta")).status, 409);
    assert.equal((await change(a, "admin")).status, 403);
    assert.equal(h.store.getTagOf(a.address)?.tag, "alpha");
  });

  it("needs the wallet's own signature", async () => {
    h = new Harness();
    const a = await TestWallet.create(h);
    const b = await TestWallet.create(h);
    await reserve(a, "alpha");
    const body = { ...b.body(h, "tag.change", "gamma"), address: a.address };
    assert.equal((await h.post("/v1/tags/change", body)).status, 403);
    assert.equal(h.store.getTagOf(a.address)?.tag, "alpha");
  });
});
