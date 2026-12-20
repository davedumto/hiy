"use client";
import { useState, type FormEvent, type ReactNode } from "react";
import { t } from "../../lib/copy.ts";
import type { Invite } from "../../invite/invite.ts";
import type { Notice, Screen, TagProblem } from "../../wallet/onboarding.ts";
import { dollars, formatReadAt, type BalanceState } from "../../wallet/format.ts";

export interface AppActions {
  create(): void;
  recover(): void;
  retry(): void;
  saveName(name: string | null): void;
  reserveTag(tag: string): void;
  skipTag(): void;
}

/** One screen of the app. Pure: the same screen and props always give the same page, so Node tests can read it. */
export function ScreenView(props: { screen: Screen; invite: Invite; actions: AppActions; balance: BalanceState; online: boolean; now: number }): ReactNode {
  const { screen, actions } = props;
  switch (screen.kind) {
    case "booting":
      return <Card><p role="status" className="note">{t("web.app.loading")}</p></Card>;
    case "unsupported":
      return <Card><h1>{t("web.app.unsupported.title")}</h1><p className="note">{t("web.app.unsupported.body")}</p></Card>;
    case "busy":
      return <Card><h1>{screen.step === "finding" ? t("onboarding.finding.title") : t("onboarding.busy.title")}</h1><p role="status" className="note">{t("web.app.loading")}</p></Card>;
    case "welcome":
      return <Welcome notice={screen.notice} invite={props.invite} actions={actions} />;
    case "setupFailed":
      return (
        <Card>
          <h1>{screen.reason === "save" ? t("onboarding.save.title") : t("onboarding.setup.title")}</h1>
          <p className="note" role="alert">{screen.reason === "save" ? t("onboarding.save.body") : t("onboarding.setup.body")}</p>
          <div className="actions"><button className="button primary" type="button" onClick={actions.retry}>{t("common.tryAgain")}</button></div>
        </Card>
      );
    case "conflict":
      return <Card><h1>{t("onboarding.conflict.title")}</h1><p className="note" role="alert">{t("web.app.recover.mismatch.body")}</p></Card>;
    case "name":
      return <NameForm actions={actions} />;
    case "tag":
      return <TagForm screen={screen} actions={actions} />;
    case "home":
      return <Home tag={screen.tag} balance={props.balance} online={props.online} now={props.now} />;
  }
}

function Card({ children }: { children: ReactNode }): ReactNode {
  return <main id="main" className="app-card">{children}</main>;
}

const NOTICE_TEXT: Record<Notice, () => ReactNode> = {
  cancelled: () => t("web.app.cancelled"),
  setup: () => t("onboarding.welcome.error"),
  notFound: () => <><strong>{t("web.app.recover.notFound.title")}</strong> {t("web.app.recover.notFound.body")}</>,
  mismatch: () => t("web.app.recover.mismatch.body"),
  recoverFailed: () => t("web.app.recover.failed.body"),
};

function Welcome({ notice, invite, actions }: { notice: Notice | undefined; invite: Invite; actions: AppActions }): ReactNode {
  return (
    <Card>
      {invite.kind === "person" && <p className="eyebrow">{t("web.invite.person.title", { tag: `@${invite.tag}` })}</p>}
      <h1>{t("onboarding.welcome.title", { biometric: t("web.app.biometric") })}</h1>
      <p className="note">{t("onboarding.welcome.body")}</p>
      {notice !== undefined && <p className="notice" role="alert">{NOTICE_TEXT[notice]()}</p>}
      <div className="actions">
        <button className="button primary" type="button" onClick={actions.create}>{t("onboarding.welcome.cta")}</button>
        <button className="button secondary" type="button" onClick={actions.recover}>{t("web.app.welcome.recover")}</button>
      </div>
    </Card>
  );
}

function NameForm({ actions }: { actions: AppActions }): ReactNode {
  const [name, setName] = useState("");
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    actions.saveName(name.trim() === "" ? null : name);
  };
  return (
    <Card>
      <form onSubmit={submit}>
        <h1>{t("onboarding.name.title")}</h1>
        <input className="field" name="name" autoComplete="given-name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("onboarding.name.placeholder")} aria-label={t("onboarding.name.placeholder")} />
        <div className="actions">
          <button className="button primary" type="submit">{t("onboarding.name.cta")}</button>
          <button className="button secondary" type="button" onClick={() => actions.saveName(null)}>{t("onboarding.name.skip")}</button>
        </div>
      </form>
    </Card>
  );
}

const TAG_PROBLEM_TEXT: Record<TagProblem, (screen: { tried?: string; suggestion?: string }) => string> = {
  invalid: () => t("onboarding.tag.invalid"),
  reserved: () => t("onboarding.tag.reserved"),
  taken: (s) => t("onboarding.tag.taken", { tag: s.tried ?? "", suggestion: s.suggestion ?? "" }),
  limit: () => t("onboarding.tag.limit"),
  cancelled: () => t("web.app.cancelled"),
  error: () => t("onboarding.tag.error"),
};

function TagForm({ screen, actions }: { screen: Extract<Screen, { kind: "tag" }>; actions: AppActions }): ReactNode {
  const [tag, setTag] = useState("");
  const clean = tag.trim().replace(/^@/, "");
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (screen.busy !== true) actions.reserveTag(clean);
  };
  return (
    <Card>
      <form onSubmit={submit}>
        <h1>{t("onboarding.tag.title")}</h1>
        <p className="note">{t("onboarding.tag.body")}</p>
        <input className="field" name="tag" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={21} value={tag} onChange={(e) => setTag(e.target.value)} placeholder={t("onboarding.tag.placeholder")} aria-label={t("onboarding.tag.placeholder")} aria-invalid={screen.problem !== undefined} />
        {screen.problem !== undefined && <p className="notice" role="alert">{TAG_PROBLEM_TEXT[screen.problem](screen)}</p>}
        <div className="actions">
          <button className="button primary" type="submit" disabled={screen.busy === true}>{t("onboarding.tag.cta", { tag: clean === "" ? t("onboarding.tag.placeholder") : clean })}</button>
          <button className="button secondary" type="button" disabled={screen.busy === true} onClick={actions.skipTag}>{t("onboarding.tag.skip")}</button>
        </div>
      </form>
    </Card>
  );
}

function Home({ tag, balance, online, now }: { tag: string | null; balance: BalanceState; online: boolean; now: number }): ReactNode {
  return (
    <Card>
      {!online && <p className="offline" role="status">{t("web.app.offline")}</p>}
      <p className="eyebrow">{t("balance.header.label")}</p>
      <h1 className="amount" aria-live="polite">
        {balance.kind === "loading" ? t("balance.header.updating") : balance.kind === "unavailable" ? t("web.app.balance.unavailable") : dollars(balance.balance)}
      </h1>
      {balance.kind === "stale" && <p className="note stale">{t("web.app.balance.stale")} · {t("balance.header.asOf", { time: formatReadAt(balance.readAt, now) })}</p>}
      <p className="note">{tag === null ? t("web.app.home.noTag") : t("web.app.home.tag", { tag })}</p>
      <p className="note">{t("web.app.home.soon")}</p>
      <p className="note small">{t("balance.header.testMode")}</p>
    </Card>
  );
}
