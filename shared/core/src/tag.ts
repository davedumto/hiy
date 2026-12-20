/** `@tags` (D-064): 3 to 20 of a-z, 0-9 and `_`, lower case, written with or without the `@`. Same rule as the relay and the Mac app. */
export const TAG_PATTERN = /^[a-z0-9_]{3,20}$/;

/** "@Kemi_01" -> "kemi_01", or null when it cannot be a tag. Surrounding spaces are ignored, inner ones are not allowed. */
export function normalizeTag(input: string): string | null {
  const text = input.trim();
  const tag = (text.startsWith("@") ? text.slice(1) : text).toLowerCase();
  return TAG_PATTERN.test(tag) ? tag : null;
}

/** A hiyve id as the relay issues it: 16 lower-case hex characters. */
export const HIYVE_ID_PATTERN = /^[0-9a-f]{16}$/;
