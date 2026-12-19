/**
 * Voice notes (P6, D-079): a short recording from one wallet to another, kept by the relay.
 *
 * - m4a only, at most 1 MB and 60 seconds. The length is read from the file itself, not taken from the client.
 * - The id is 128 random bits. Only the two wallets (the one that uploaded and the one it is for) can fetch it, with their session.
 *   Anyone else gets the same answer as for an id that does not exist.
 * - It is attached to a hiy by id (`voiceId` on `/v1/hiys/prepare`), which the relay checks: same sender, same recipient.
 * - Testnet only. Nothing here is end-to-end encrypted yet; the relay can hear it. The README says so.
 */
import { randomBytes } from "node:crypto";
import { ApiError } from "./errors.js";
import type { VoiceMeta, Store } from "./store.js";

export const MAX_VOICE_BYTES = 1024 * 1024;
export const MAX_VOICE_MS = 60_000;
/** A recording a little over a minute is a minute of speech plus encoder padding. */
const LENGTH_SLACK_MS = 500;
export const MAX_VOICE_PER_DAY = 100;

/** The length in milliseconds of an m4a, read from its `moov/mvhd` box, or `null` when the bytes are not a readable m4a. */
export function m4aDurationMs(bytes: Buffer): number | null {
  const ftyp = findBox(bytes, 0, bytes.length, "ftyp");
  if (!ftyp) return null;
  const brand = bytes.toString("latin1", ftyp.start, ftyp.start + 4);
  if (!["M4A ", "mp42", "isom", "M4B ", "iso2"].includes(brand)) return null;
  const moov = findBox(bytes, 0, bytes.length, "moov");
  if (!moov) return null;
  const mvhd = findBox(bytes, moov.start, moov.end, "mvhd");
  if (!mvhd) return null;
  const version = bytes[mvhd.start];
  let timescale: number;
  let duration: number;
  if (version === 0 && mvhd.end - mvhd.start >= 20) {
    timescale = bytes.readUInt32BE(mvhd.start + 12);
    duration = bytes.readUInt32BE(mvhd.start + 16);
  } else if (version === 1 && mvhd.end - mvhd.start >= 32) {
    timescale = bytes.readUInt32BE(mvhd.start + 20);
    duration = Number(bytes.readBigUInt64BE(mvhd.start + 24));
  } else {
    return null;
  }
  if (timescale === 0) return null;
  return Math.round((duration * 1000) / timescale);
}

/** The first box called `type` between `from` and `to`: where its content starts and ends. */
function findBox(bytes: Buffer, from: number, to: number, type: string): { start: number; end: number } | null {
  let offset = from;
  while (offset + 8 <= to) {
    let size = bytes.readUInt32BE(offset);
    const name = bytes.toString("latin1", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      if (offset + 16 > to) return null;
      size = Number(bytes.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = to - offset;
    }
    if (size < header || offset + size > to) return null;
    if (name === type) return { start: offset + header, end: offset + size };
    offset += size;
  }
  return null;
}

export interface VoiceDeps {
  store: Store;
  now: () => number;
  limitAccount: (key: string) => void;
}

export class VoiceService {
  constructor(private readonly d: VoiceDeps) {}

  upload(uploader: string, to: string, bytes: unknown): VoiceMeta {
    this.d.limitAccount(uploader);
    if (to === uploader) throw new ApiError("invalid_request", "a voice note is for someone else");
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ApiError("invalid_request", "send the recording as audio/mp4");
    if (bytes.length > MAX_VOICE_BYTES) throw new ApiError("too_large", "a voice note is at most 1 MB");
    const durationMs = m4aDurationMs(bytes);
    if (durationMs === null) throw new ApiError("invalid_request", "that is not an m4a recording");
    if (durationMs > MAX_VOICE_MS + LENGTH_SLACK_MS) throw new ApiError("invalid_request", "a voice note is at most 60 seconds");
    const now = Math.floor(this.d.now() / 1000);
    if (this.d.store.countVoiceSince(uploader, now - 24 * 3600) >= MAX_VOICE_PER_DAY) throw new ApiError("rate_limited", "too many voice notes today");
    const meta: VoiceMeta = { id: randomBytes(16).toString("hex"), uploader, recipient: to, durationMs, size: bytes.length, createdAt: now };
    this.d.store.insertVoice(meta, bytes);
    return meta;
  }

  /** The recording, for the wallet that sent it or the wallet it is for. Anyone else learns nothing. */
  fetch(account: string, id: string): { meta: VoiceMeta; bytes: Buffer } {
    this.d.limitAccount(account);
    const meta = this.d.store.getVoiceMeta(id);
    if (!meta || (meta.uploader !== account && meta.recipient !== account)) throw new ApiError("not_found", "no such voice note");
    const bytes = this.d.store.getVoiceBytes(id);
    if (!bytes) throw new ApiError("not_found", "no such voice note");
    return { meta, bytes };
  }
}
