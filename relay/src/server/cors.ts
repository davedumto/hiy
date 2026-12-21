/**
 * Browser access (D-111). The web app at hiy-passkey.vercel.app calls the relay from the browser, so the relay answers CORS, for
 * the origins in `WEB_ORIGINS` and no others. There is no wildcard: a page on any other site gets no CORS headers, so the browser
 * will not let it read an answer. (CORS does not stop a server or `curl`; the relay's own checks, rate limits and signatures do.)
 */
export const DEFAULT_WEB_ORIGINS = ["https://hiy-passkey.vercel.app"];

/** `PUT` is only for the profile picture (D-120, D-121). */
export const ALLOWED_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
/** `Authorization` carries the session token (D-077) for asks, hiyves and voice notes; it is a bearer header, never a cookie. */
export const ALLOWED_HEADERS = "Content-Type, Authorization";
/** Seconds a browser may cache a preflight answer. */
export const PREFLIGHT_MAX_AGE_SECONDS = 600;

/** An origin is scheme://host[:port] with nothing after it: https, or http on localhost for development. */
const ORIGIN = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?)$/;

/** Parses `WEB_ORIGINS` (comma separated). Throws on a wildcard or anything that is not a plain origin. */
export function parseOrigins(text: string): string[] {
  const origins = text.split(",").map((s) => s.trim()).filter(Boolean);
  for (const o of origins) {
    if (!ORIGIN.test(o)) throw new Error(`WEB_ORIGINS: "${o}" is not an origin (https://host, or http://localhost for development; no wildcard, no path)`);
  }
  return [...new Set(origins)];
}

export interface CorsHeaders { [name: string]: string }

/** Headers for a request from `origin`: the allowed origin echoed back, or none at all. */
export function corsHeaders(origin: string | undefined, allowed: readonly string[], preflight: boolean): CorsHeaders {
  if (origin === undefined || !allowed.includes(origin)) return {};
  const headers: CorsHeaders = {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Expose-Headers": "Retry-After",
  };
  if (preflight) {
    headers["Access-Control-Allow-Methods"] = ALLOWED_METHODS;
    headers["Access-Control-Allow-Headers"] = ALLOWED_HEADERS;
    headers["Access-Control-Max-Age"] = String(PREFLIGHT_MAX_AGE_SECONDS);
  }
  return headers;
}
