/**
 * Profile pictures (D-120): the picture a person chose to share, kept by the relay.
 *
 * - One per wallet, a JPEG of at most 64 KB and 512 by 512 pixels. The size is read from the file itself, not taken from the client.
 * - Only the wallet itself puts or removes it (its session). Removing it deletes the bytes.
 * - Only the wallet itself and wallets it has dealt with (a hiy, an ask or a hiyve in common) can fetch it, with their session.
 *   Anyone else gets the same answer as for a wallet with no picture.
 * - Testnet only. The relay can see the picture.
 */
import { ApiError } from "./errors.js";
import type { Store } from "./store.js";

export const MAX_AVATAR_BYTES = 64 * 1024;
export const MAX_AVATAR_SIDE = 512;
export const MAX_AVATAR_CHANGES_PER_DAY = 20;

/** The width and height of a baseline or progressive JPEG, from its first frame header, or `null` when the bytes are not a JPEG. */
export function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (at + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

export interface AvatarDeps {
  store: Store;
  now: () => number;
  limitAccount: (key: string) => void;
}

export class AvatarService {
  /** When each wallet last changed its picture (seconds), to keep a loop from rewriting it. */
  private readonly changes = new Map<string, number[]>();

  constructor(private readonly d: AvatarDeps) {}

  put(account: string, bytes: unknown): { updatedAt: number; size: number } {
    this.d.limitAccount(account);
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new ApiError("invalid_request", "send the picture as image/jpeg");
    if (bytes.length > MAX_AVATAR_BYTES) throw new ApiError("too_large", "a picture is at most 64 KB");
    const size = jpegSize(bytes);
    if (size === null || size.width === 0 || size.height === 0) throw new ApiError("invalid_request", "that is not a JPEG picture");
    if (size.width > MAX_AVATAR_SIDE || size.height > MAX_AVATAR_SIDE) throw new ApiError("invalid_request", "a picture is at most 512 by 512 pixels");
    const now = Math.floor(this.d.now() / 1000);
    this.noteChange(account, now);
    this.d.store.putAvatar(account, bytes, now);
    return { updatedAt: now, size: bytes.length };
  }

  remove(account: string): void {
    this.d.limitAccount(account);
    this.noteChange(account, Math.floor(this.d.now() / 1000));
    this.d.store.deleteAvatar(account);
  }

  /** The picture of `owner` for `viewer`: their own, or one of a wallet they have dealt with. Otherwise "not found", whatever the reason. */
  fetch(viewer: string, owner: string): { bytes: Buffer; updatedAt: number } {
    this.d.limitAccount(viewer);
    const found = this.d.store.getAvatar(owner);
    if (!found || (viewer !== owner && !this.d.store.haveDealings(viewer, owner))) throw new ApiError("not_found", "no picture");
    return found;
  }

  private noteChange(account: string, now: number): void {
    const recent = (this.changes.get(account) ?? []).filter((t) => t > now - 24 * 3600);
    if (recent.length >= MAX_AVATAR_CHANGES_PER_DAY) throw new ApiError("rate_limited", "too many picture changes today");
    recent.push(now);
    this.changes.set(account, recent);
  }
}
