/**
 * Recording a voice note in the browser. The relay takes only an m4a (`audio/mp4`, at most 1 MB and 60 seconds, D-079), so a
 * browser that cannot record `audio/mp4` (Chrome and Firefox record webm) is told so plainly rather than sending something the
 * relay will refuse. Safari on iPhone and Mac records `audio/mp4`. The browser objects come in as `deps`, so Node tests drive it.
 */
import type { VoiceClip } from "./controller.ts";

export const MAX_VOICE_MS = 60_000;
export const MAX_VOICE_BYTES = 1024 * 1024;
/** Shorter than this is an accidental tap, not a note (the Mac says "Hold a little longer"). */
export const MIN_VOICE_MS = 500;
export const VOICE_MIME = "audio/mp4";

export type RecordFailure = "unsupported" | "denied" | "short" | "tooBig" | "failed";

/** The copy key that says why recording did not give a note. */
export const RECORD_FAILURE_KEY: Record<RecordFailure, string> = {
  unsupported: "web.voice.unsupported",
  denied: "web.voice.denied",
  short: "voice.record.short",
  tooBig: "voice.error.send",
  failed: "voice.error.record",
};

export class RecordError extends Error {
  constructor(readonly failure: RecordFailure) {
    super(failure);
    this.name = "RecordError";
  }
}

export interface RecorderLike {
  start(): void;
  stop(): void;
  ondata: ((data: Blob) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
}

export interface VoiceDeps {
  /** Whether this browser can record the type the relay takes. */
  canRecord(): boolean;
  /** Ask for the microphone. Rejects when denied. */
  openMicrophone(): Promise<{ stop(): void }>;
  createRecorder(stream: { stop(): void }): RecorderLike;
  now(): number;
  /** Starts a timer; returns how to cancel it. */
  later(ms: number, fn: () => void): () => void;
  /** The bytes of a blob. */
  bytesOf(blob: Blob): Promise<Uint8Array>;
}

/** One recording at a time: `begin()` on press, `finish()` on release (or at 60 seconds, which finishes by itself). */
export class VoiceRecorder {
  private recorder: RecorderLike | null = null;
  private stream: { stop(): void } | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private cancelTimer: (() => void) | null = null;
  private done: Promise<VoiceClip> | null = null;
  private settle: { resolve(c: VoiceClip): void; reject(e: RecordError): void } | null = null;

  constructor(private readonly d: VoiceDeps) {}

  get recording(): boolean {
    return this.recorder !== null;
  }

  async begin(): Promise<void> {
    if (this.recorder !== null) return;
    if (!this.d.canRecord()) throw new RecordError("unsupported");
    let stream: { stop(): void };
    try {
      stream = await this.d.openMicrophone();
    } catch {
      throw new RecordError("denied");
    }
    this.stream = stream;
    this.chunks = [];
    const recorder = this.d.createRecorder(stream);
    this.recorder = recorder;
    this.done = new Promise<VoiceClip>((resolve, reject) => { this.settle = { resolve, reject }; });
    // Nobody waits for `done` until `finish()`; a rejection before then must not be reported as unhandled.
    this.done.catch(() => undefined);
    recorder.ondata = (data) => { if (data.size > 0) this.chunks.push(data); };
    recorder.onerror = () => this.end(new RecordError("failed"));
    recorder.onstop = () => void this.complete();
    this.startedAt = this.d.now();
    recorder.start();
    this.cancelTimer = this.d.later(MAX_VOICE_MS, () => this.recorder?.stop());
  }

  /** Stops and returns the note. Rejects with why, and releases the microphone either way. */
  async finish(): Promise<VoiceClip> {
    const done = this.done;
    if (this.recorder === null || done === null) throw new RecordError("failed");
    this.recorder.stop();
    return done;
  }

  /** Throws the take away (the sheet closed while recording). */
  abandon(): void {
    try { this.recorder?.stop(); } catch { /* already stopped */ }
    this.end(new RecordError("failed"));
  }

  private async complete(): Promise<void> {
    const elapsed = Math.min(this.d.now() - this.startedAt, MAX_VOICE_MS);
    const blob = new Blob(this.chunks, { type: VOICE_MIME });
    if (elapsed < MIN_VOICE_MS) return this.end(new RecordError("short"));
    if (blob.size === 0) return this.end(new RecordError("failed"));
    if (blob.size > MAX_VOICE_BYTES) return this.end(new RecordError("tooBig"));
    try {
      this.end(null, { bytes: await this.d.bytesOf(blob), durationMs: elapsed });
    } catch {
      this.end(new RecordError("failed"));
    }
  }

  private end(error: RecordError | null, clip?: VoiceClip): void {
    const settle = this.settle;
    if (this.recorder !== null) { this.recorder.ondata = null; this.recorder.onstop = null; this.recorder.onerror = null; }
    this.cancelTimer?.();
    this.stream?.stop();
    this.recorder = null;
    this.stream = null;
    this.cancelTimer = null;
    this.settle = null;
    this.done = null;
    this.chunks = [];
    if (settle === null) return;
    if (error !== null) settle.reject(error);
    else settle.resolve(clip!);
  }
}

/** `mm:ss` as the Mac shows a note's length ("0:12"). */
export function clock(durationMs: number): string {
  const total = Math.max(0, Math.round(durationMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
