/**
 * Invite links (D-096 and the plan's route map): one https link opens a page that offers "Open in Hiy for Mac" (the hiy:// scheme)
 * or "Continue on the web". The page only reads the link. It never sends, asks or signs anything.
 *
 *   /@{tag}      a person invites you: hiy://send?to=@tag, web /app?invite=tag:{tag}
 *   /h/{id}      a hiyve invites you:  hiy://open,        web /app?invite=hiyve:{id}
 */
import { HIYVE_ID_PATTERN, normalizeTag } from "../../../../shared/core/src/tag.ts";

export type Invite = { kind: "person"; tag: string } | { kind: "hiyve"; id: string } | { kind: "invalid" };

/** What a path means. A tag is matched exactly (lower case, 3 to 20 characters); anything else is invalid, never guessed at. */
export function parseInvitePath(pathname: string): Invite {
  const path = pathname.replace(/\/+$/, "");
  const person = /^\/@([^/]+)$/.exec(path);
  if (person) {
    const raw = decodeURIComponentSafe(person[1]!);
    const tag = raw === null || raw !== raw.trim() ? null : normalizeTag(raw);
    return tag === null ? { kind: "invalid" } : { kind: "person", tag };
  }
  const hiyve = /^\/h\/([^/]+)$/.exec(path);
  if (hiyve && HIYVE_ID_PATTERN.test(hiyve[1]!)) return { kind: "hiyve", id: hiyve[1]! };
  return { kind: "invalid" };
}

function decodeURIComponentSafe(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/** The link that opens the Mac app. A hiyve has no Mac deep link yet, so it opens the app. */
export function macLink(invite: Invite): string {
  return invite.kind === "person" ? `hiy://send?to=@${invite.tag}` : "hiy://open";
}

/** The link that continues on the web. The invite rides in the query string and the app keeps it in memory. */
export function webLink(invite: Invite): string {
  if (invite.kind === "person") return `/app?invite=tag:${invite.tag}`;
  if (invite.kind === "hiyve") return `/app?invite=hiyve:${invite.id}`;
  return "/app";
}

/** The reverse of `webLink`: the app reads `?invite=` and gets the same invite back, or `invalid`. */
export function parseInviteQuery(search: string): Invite {
  const value = new URLSearchParams(search).get("invite");
  if (value === null) return { kind: "invalid" };
  const [kind, rest = ""] = [value.slice(0, value.indexOf(":")), value.slice(value.indexOf(":") + 1)];
  if (kind === "tag") {
    const tag = normalizeTag(rest);
    return tag !== null && tag === rest ? { kind: "person", tag } : { kind: "invalid" };
  }
  if (kind === "hiyve" && HIYVE_ID_PATTERN.test(rest)) return { kind: "hiyve", id: rest };
  return { kind: "invalid" };
}
