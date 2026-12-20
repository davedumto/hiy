"use client";
import { useEffect, useState } from "react";
import { t } from "../lib/copy.ts";
import { macLink, parseInvitePath, webLink, type Invite } from "../invite/invite.ts";

/** Reads the link it was opened with and offers the two ways in. Only reads: it never sends, asks or signs anything. */
export function InviteView() {
  const [invite, setInvite] = useState<Invite | null>(null);
  useEffect(() => {
    const parsed = parseInvitePath(location.pathname);
    setInvite(parsed);
    const heading = parsed.kind === "person" ? t("web.invite.person.title", { tag: `@${parsed.tag}` }) : parsed.kind === "hiyve" ? t("web.invite.hiyve.title") : t("web.invite.invalid.title");
    document.title = heading;
  }, []);

  if (invite === null) {
    return (
      <noscript>
        <h1>{t("web.invite.hiyve.title")}</h1>
        <p className="note">{t("web.invite.hiyve.body")}</p>
        <div className="actions"><a className="button primary" href="/app">{t("web.invite.continue")}</a></div>
      </noscript>
    );
  }
  if (invite.kind === "invalid") {
    return (
      <>
        <h1>{t("web.invite.invalid.title")}</h1>
        <p className="note">{t("web.invite.invalid.body")}</p>
        <div className="actions"><a className="button primary" href="/app">{t("web.invite.invalid.open")}</a></div>
      </>
    );
  }
  return (
    <>
      <h1>{invite.kind === "person" ? t("web.invite.person.title", { tag: `@${invite.tag}` }) : t("web.invite.hiyve.title")}</h1>
      <p className="note">{invite.kind === "person" ? t("web.invite.person.body", { tag: `@${invite.tag}` }) : t("web.invite.hiyve.body")}</p>
      <div className="actions">
        <a className="button primary" href={webLink(invite)}>{t("web.invite.continue")}</a>
        <a className="button secondary" href={macLink(invite)}>{t("web.invite.mac")}</a>
      </div>
    </>
  );
}
