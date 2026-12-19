import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KeyedMutex } from "./mutex.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("KeyedMutex", () => {
  it("runs the same key one at a time, in order", async () => {
    const m = new KeyedMutex();
    const log: string[] = [];
    const job = (name: string, ms: number) => async () => {
      log.push(`start ${name}`);
      await sleep(ms);
      log.push(`end ${name}`);
      return name;
    };
    const results = await Promise.all([m.run("k", job("a", 20)), m.run("k", job("b", 1)), m.run("k", job("c", 1))]);
    assert.deepEqual(results, ["a", "b", "c"]);
    assert.deepEqual(log, ["start a", "end a", "start b", "end b", "start c", "end c"]);
  });

  it("runs different keys in parallel", async () => {
    const m = new KeyedMutex();
    const log: string[] = [];
    await Promise.all([
      m.run("x", async () => { log.push("x start"); await sleep(20); log.push("x end"); }),
      m.run("y", async () => { log.push("y start"); await sleep(1); log.push("y end"); }),
    ]);
    assert.deepEqual(log, ["x start", "y start", "y end", "x end"]);
  });

  it("a failing job rejects its own caller and does not block the next one", async () => {
    const m = new KeyedMutex();
    const failing = m.run("k", async () => { await sleep(5); throw new Error("boom"); });
    const next = m.run("k", async () => "ok");
    await assert.rejects(failing, /boom/);
    assert.equal(await next, "ok");
  });

  it("forgets a key when its queue drains", async () => {
    const m = new KeyedMutex();
    await m.run("k", async () => 1);
    assert.equal((m as unknown as { tails: Map<string, unknown> }).tails.size, 0);
  });

  it("a job that throws synchronously still rejects cleanly", async () => {
    const m = new KeyedMutex();
    await assert.rejects(m.run("k", () => { throw new Error("sync"); }), /sync/);
    assert.equal(await m.run("k", async () => "after"), "after");
  });
});
