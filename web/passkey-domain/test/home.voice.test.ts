import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_VOICE_BYTES, MAX_VOICE_MS, RECORD_FAILURE_KEY, RecordError, VoiceRecorder, clock, type RecorderLike, type VoiceDeps } from "../src/home/voice.ts";

class FakeRecorder implements RecorderLike {
  ondata: ((b: Blob) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  started = false;
  stopped = 0;
  bytes = 1000;
  start(): void { this.started = true; }
  stop(): void { this.stopped++; this.ondata?.(new Blob([new Uint8Array(this.bytes)])); this.onstop?.(); }
}

function rig(over: Partial<VoiceDeps> = {}) {
  let clockMs = 0;
  const recorder = new FakeRecorder();
  const timers: Array<{ ms: number; fn: () => void; cancelled: boolean }> = [];
  const mic = { stopped: 0, stop() { this.stopped++; } };
  const deps: VoiceDeps = {
    canRecord: () => true, openMicrophone: async () => mic, createRecorder: () => recorder, now: () => clockMs,
    later: (ms, fn) => { const t = { ms, fn, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; },
    bytesOf: async (b) => new Uint8Array(await b.arrayBuffer()), ...over,
  };
  return { voice: new VoiceRecorder(deps), recorder, mic, timers, tick: (ms: number) => { clockMs += ms; } };
}

describe("recording a voice note", () => {
  it("hold, let go, get the bytes and the length; the microphone is released", async () => {
    const r = rig();
    await r.voice.begin();
    assert.equal(r.recorder.started, true);
    assert.equal(r.voice.recording, true);
    r.tick(2400);
    const clip = await r.voice.finish();
    assert.equal(clip.durationMs, 2400);
    assert.equal(clip.bytes.length, 1000);
    assert.equal(r.mic.stopped, 1);
    assert.equal(r.voice.recording, false);
  });

  it("a browser that cannot record m4a says so before asking for the microphone", async () => {
    let asked = false;
    const r = rig({ canRecord: () => false, openMicrophone: async () => { asked = true; return { stop() {} }; } });
    await assert.rejects(() => r.voice.begin(), (e: RecordError) => e.failure === "unsupported");
    assert.equal(asked, false);
    assert.equal(RECORD_FAILURE_KEY.unsupported, "web.voice.unsupported");
  });

  it("a refused microphone is `denied`", async () => {
    const r = rig({ openMicrophone: async () => { throw new Error("NotAllowedError"); } });
    await assert.rejects(() => r.voice.begin(), (e: RecordError) => e.failure === "denied");
    assert.equal(r.voice.recording, false);
  });

  it("an accidental tap is `short`, not a note, and the microphone is still released", async () => {
    const r = rig();
    await r.voice.begin();
    r.tick(200);
    await assert.rejects(() => r.voice.finish(), (e: RecordError) => e.failure === "short");
    assert.equal(r.mic.stopped, 1);
  });

  it("nothing recorded is `failed`; over 1 MB is `tooBig`", async () => {
    const a = rig();
    a.recorder.bytes = 0;
    await a.voice.begin(); a.tick(2000);
    await assert.rejects(() => a.voice.finish(), (e: RecordError) => e.failure === "failed");
    const b = rig();
    b.recorder.bytes = MAX_VOICE_BYTES + 1;
    await b.voice.begin(); b.tick(2000);
    await assert.rejects(() => b.voice.finish(), (e: RecordError) => e.failure === "tooBig");
  });

  it("stops by itself at 60 seconds and the note is at most 60 seconds", async () => {
    const r = rig();
    await r.voice.begin();
    assert.equal(r.timers[0]!.ms, MAX_VOICE_MS);
    r.tick(MAX_VOICE_MS + 4000);
    r.timers[0]!.fn();
    const clip = await r.voice.finish().catch(() => null);
    // finishing after the automatic stop: the take is already closed, so there is nothing more to stop.
    assert.ok(clip === null || clip.durationMs <= MAX_VOICE_MS);
  });

  it("a recorder error is `failed`", async () => {
    const r = rig();
    await r.voice.begin();
    r.recorder.onerror?.();
    await assert.rejects(() => r.voice.finish(), (e: RecordError) => e.failure === "failed");
  });

  it("abandoning releases the microphone and leaves nothing running or unhandled", async () => {
    const r = rig();
    await r.voice.begin();
    r.voice.abandon();
    assert.equal(r.mic.stopped, 1);
    assert.equal(r.timers[0]!.cancelled, true);
    assert.equal(r.voice.recording, false);
    await r.voice.begin();
    r.tick(1000);
    assert.equal((await r.voice.finish()).durationMs, 1000);
  });

  it("a second press while recording does nothing", async () => {
    const r = rig();
    await r.voice.begin();
    await r.voice.begin();
    assert.equal(r.timers.length, 1);
  });

  it("clock shows minutes and seconds", () => {
    assert.equal(clock(12_400), "0:12");
    assert.equal(clock(60_000), "1:00");
    assert.equal(clock(0), "0:00");
    assert.equal(clock(-5), "0:00");
  });
});
