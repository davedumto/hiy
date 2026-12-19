/** `@tags` (D-064): reserve, change and exact lookup. A tag is how a person is found; there is no search by prefix. */
import { ApiError } from "./errors.js";
import { RateLimiter, enforceLimit } from "./rateLimit.js";
import { verifySigned, type SignedFields, type SignedRequestDeps } from "./signedRequest.js";

export const TAG_PATTERN = /^[a-z0-9_]{3,20}$/;
export const RESERVED_TAGS: ReadonlySet<string> = new Set(["hiy", "admin", "support", "help", "bank", "cash", "official", "team"]);
export const TAG_CHANGE_INTERVAL_SECONDS = 30 * 24 * 3600;
export const TAG_LOCK_SECONDS = 30 * 24 * 3600;

/** "@Kemi_01" -> "kemi_01". Throws `invalid_request` when it is not a tag. */
export function normalizeTag(input: string): string {
  const tag = (input.startsWith("@") ? input.slice(1) : input).toLowerCase();
  if (!TAG_PATTERN.test(tag)) throw new ApiError("invalid_request", "a tag is 3 to 20 letters, digits or underscores");
  return tag;
}

export interface TagServiceDeps extends SignedRequestDeps {
  lookupLimiter: RateLimiter;
  writeLimiter: RateLimiter;
}

export class TagService {
  constructor(private readonly d: TagServiceDeps) {}

  /** Exact lookup. Rate limited per client so the directory cannot be walked. */
  lookup(tag: string, client: string): { tag: string; address: string } {
    enforceLimit(this.d.lookupLimiter, client, "client");
    const found = this.d.store.getTag(normalizeTag(tag));
    if (!found) throw new ApiError("not_found", "nobody has that tag");
    return { tag: found.tag, address: found.address };
  }

  /** The tag of one wallet, or null. */
  of(address: string, client: string): { tag: string | null } {
    enforceLimit(this.d.lookupLimiter, client, "client");
    return { tag: this.d.store.getTagOf(address)?.tag ?? null };
  }

  async reserve(input: string, f: SignedFields, client: string): Promise<{ tag: string; address: string }> {
    enforceLimit(this.d.writeLimiter, client, "client");
    const tag = normalizeTag(input);
    this.assertAllowed(tag);
    const address = await verifySigned(this.d, "tag.reserve", tag, f);
    const now = Math.floor(this.d.now() / 1000);
    if (this.d.store.getTagOf(address)) throw new ApiError("conflict", "this wallet already has a tag; change it instead");
    this.assertFree(tag, now);
    this.d.store.insertTag(tag, address, now);
    return { tag, address };
  }

  async change(input: string, f: SignedFields, client: string): Promise<{ tag: string; address: string }> {
    enforceLimit(this.d.writeLimiter, client, "client");
    const tag = normalizeTag(input);
    this.assertAllowed(tag);
    const address = await verifySigned(this.d, "tag.change", tag, f);
    const now = Math.floor(this.d.now() / 1000);
    const current = this.d.store.getTagOf(address);
    if (!current) throw new ApiError("not_found", "this wallet has no tag to change; reserve one first");
    if (current.tag === tag) throw new ApiError("invalid_request", "that is already your tag");
    const last = current.changedAt;
    if (last !== null && now < last + TAG_CHANGE_INTERVAL_SECONDS) {
      throw new ApiError("conflict", "a tag can be changed once every 30 days", { cause: `next change at ${last + TAG_CHANGE_INTERVAL_SECONDS}` });
    }
    this.assertFree(tag, now);
    this.d.store.changeTag(address, tag, now, now + TAG_LOCK_SECONDS);
    return { tag, address };
  }

  private assertAllowed(tag: string): void {
    if (RESERVED_TAGS.has(tag)) throw new ApiError("policy_denied", "that tag is reserved");
  }

  private assertFree(tag: string, now: number): void {
    if (this.d.store.getTag(tag)) throw new ApiError("conflict", "that tag is taken");
    if (this.d.store.tagLockedUntil(tag, now) > 0) throw new ApiError("conflict", "that tag was just given up and is held for a while");
  }
}
