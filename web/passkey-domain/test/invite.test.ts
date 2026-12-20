import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { macLink, parseInvitePath, parseInviteQuery, webLink } from "../src/invite/invite.ts";

const ID = "0123456789abcdef";

describe("invite paths", () => {
  it("a person: /@tag", () => assert.deepEqual(parseInvitePath("/@tobi"), { kind: "person", tag: "tobi" }));
  it("a tag is lower-cased", () => assert.deepEqual(parseInvitePath("/@Kemi_01"), { kind: "person", tag: "kemi_01" }));
  it("a trailing slash is fine", () => assert.deepEqual(parseInvitePath("/@tobi/"), { kind: "person", tag: "tobi" }));
  it("a hiyve: /h/{id}", () => assert.deepEqual(parseInvitePath(`/h/${ID}`), { kind: "hiyve", id: ID }));
  it("a hiyve with a trailing slash", () => assert.deepEqual(parseInvitePath(`/h/${ID}/`), { kind: "hiyve", id: ID }));

  const invalid = [
    "/", "/@", "/@ab", `/@${"a".repeat(21)}`, "/@to bi", "/@tobi/extra", "/@%20tobi", "/@tobi%20", "/@%E0%A4%A", "/@to%2Fbi", "/@%3Cscript%3E",
    '/@a"onmouseover="x', "/@javascript:alert(1)", "/h", "/h/", "/h/abc", `/h/${ID.toUpperCase()}`, `/h/${ID}0`, `/h/${ID}/extra`, "/h/../app", "/app", "/x/@tobi", "//@tobi",
  ];
  for (const path of invalid) it(`is invalid: ${path}`, () => assert.deepEqual(parseInvitePath(path), { kind: "invalid" }));
});

describe("invite links", () => {
  const person = { kind: "person", tag: "tobi" } as const;
  const hiyve = { kind: "hiyve", id: ID } as const;
  it("the Mac link opens the amount sheet for a person and the app for a hiyve", () => {
    assert.equal(macLink(person), "hiy://send?to=@tobi");
    assert.equal(macLink(hiyve), "hiy://open");
  });
  it("the web link carries the invite in the query string", () => {
    assert.equal(webLink(person), "/app?invite=tag:tobi");
    assert.equal(webLink(hiyve), `/app?invite=hiyve:${ID}`);
    assert.equal(webLink({ kind: "invalid" }), "/app");
  });
  it("the app reads back what the page wrote", () => {
    assert.deepEqual(parseInviteQuery(new URL(`https://x.test${webLink(person)}`).search), person);
    assert.deepEqual(parseInviteQuery(new URL(`https://x.test${webLink(hiyve)}`).search), hiyve);
  });
  for (const search of ["", "?invite=", "?invite=tag:", "?invite=tag:AB", "?invite=tag:Tobi", "?invite=tag:to bi", "?invite=hiyve:xyz", "?invite=other:1", "?invite=tobi", "?x=tag:tobi"]) {
    it(`the app ignores ${JSON.stringify(search)}`, () => assert.deepEqual(parseInviteQuery(search), { kind: "invalid" }));
  }
  it("no link built from a parsed path can carry anything but a tag or an id", () => {
    for (const path of ["/@tobi", "/@KEMI_01", `/h/${ID}`]) {
      const invite = parseInvitePath(path);
      assert.match(webLink(invite), /^\/app\?invite=(tag:[a-z0-9_]{3,20}|hiyve:[0-9a-f]{16})$/);
      assert.match(macLink(invite), /^hiy:\/\/(send\?to=@[a-z0-9_]{3,20}|open)$/);
    }
  });
});
