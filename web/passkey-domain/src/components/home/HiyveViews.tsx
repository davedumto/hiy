"use client";
/** Hiyves: the honeycomb, a hiyve's thread, bill cards, and the screens to start a hiyve and share a bill (Mac HiyveViews.swift). */
import { useState, type FormEvent, type ReactNode } from "react";
import { hexPoints, layout } from "../../home/honeycomb.ts";
import type { BillSheetState, HomeState, NewHiyveState } from "../../home/controller.ts";
import { billProgress, hiyveMembersExcept, myShare } from "../../home/threads.ts";
import { shortTime } from "../../home/preview.ts";
import { t } from "../../lib/copy.ts";
import { dollars, dollarsToCents } from "../../wallet/format.ts";
import type { Bill, Hiyve } from "../../wallet/social.ts";
import { BackIcon } from "../icons.tsx";
import { Avatar, StatusChip, displayName, type HomeViewProps } from "./parts.tsx";

const SCALE = 22;

/** 2 to 12 touching hexagons; a hexagon is honey once that person's share is paid and confirmed (HoneycombView). */
export function Honeycomb({ people, paid }: { people: string[]; paid: ReadonlySet<string> }): ReactNode {
  const { cells, width, height } = layout(people.length);
  if (cells.length === 0) return null;
  const done = people.filter((a) => paid.has(a)).length;
  return (
    <svg className="hy-honeycomb" viewBox={`0 0 ${(width * SCALE).toFixed(1)} ${(height * SCALE).toFixed(1)}`} width={width * SCALE} height={height * SCALE} role="img" aria-label={t("hiyve.honeycomb.label", { count: people.length, paid: done })}>
      {cells.map((c, i) => <polygon key={people[i]} points={hexPoints(c.x, c.y, SCALE * 0.94)} className={paid.has(people[i]!) ? "cell paid" : "cell"} />)}
    </svg>
  );
}

/** The first card of a hiyve: everyone in it and the way to share a bill (HiyveMembersCard). */
function HiyveMembersCard({ hiyve, props }: { hiyve: Hiyve; props: HomeViewProps }): ReactNode {
  const people = hiyve.members.map((m) => m.address);
  return (
    <article className="hy-card">
      <Honeycomb people={people} paid={new Set()} />
      <p className="hy-card-title">{t("web.hiyve.members", { count: people.length })}</p>
      <div className="hy-card-actions"><button type="button" className="hy-pill" onClick={() => props.actions.openBill(hiyve.id)}>{t("hiyve.bill.action")}</button></div>
    </article>
  );
}

/** A bill in a hiyve's thread: title and total, who has paid, how much is in (BillCardView). */
function BillCardView({ bill, props }: { bill: Bill; props: HomeViewProps }): ReactNode {
  const me = props.state.me.address;
  const p = billProgress(bill);
  const mine = myShare(bill, me);
  const paidSet = new Set(p.paid);
  const percent = p.total === 0n ? 0 : Number((p.collected * 100n) / p.total);
  const hiyveName = props.state.hiyves.find((h) => h.id === bill.hiyveId)?.name ?? "";
  const iPaid = bill.shares.some((s) => s.address === me && s.state === "paid");
  return (
    <article className={`hy-card bill${p.settled ? " settled" : ""}`}>
      <p className="hy-card-amount">{dollars(bill.total)}</p>
      <p className="hy-card-title">{bill.title}</p>
      <Honeycomb people={p.owing} paid={paidSet} />
      <div className="hy-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("hiyve.card.progress", { settled: dollarsToCents(p.collected), total: dollarsToCents(p.total) })}><i style={{ width: `${percent}%` }} /></div>
      <p className="hy-card-note">{t("hiyve.card.progress", { settled: dollarsToCents(p.collected), total: dollarsToCents(p.total) })}</p>
      {p.settled && <><p className="hy-card-title">{t("hiyve.settled.title")}</p><p className="hy-card-note">{t("hiyve.settled.body", { title: bill.title })}</p></>}
      <footer className="hy-card-foot">
        {mine !== null && bill.creator !== me
          ? <button type="button" className="hy-pill primary" onClick={() => props.actions.payShare(bill)}>{t("hiyve.card.pay", { amount: dollarsToCents(mine) })}</button>
          : iPaid ? <StatusChip>{t("hiyve.card.paid")}</StatusChip> : <StatusChip>{p.settled ? t("hiyve.card.paid") : t("hiyve.live.waiting", { count: p.owing.length - p.paid.length })}</StatusChip>}
        <time>{shortTime(bill.createdAt * 1000, props.now)}</time>
      </footer>
      {iPaid && bill.creator !== me && <p className="hy-card-note small">{t("hiyve.card.paidFor", { name: hiyveName, title: bill.title })}</p>}
    </article>
  );
}

export function HiyveThread({ hiyve, props }: { hiyve: Hiyve; props: HomeViewProps }): ReactNode {
  const bills = [...(props.state.bills[hiyve.id] ?? [])].sort((a, b) => a.createdAt - b.createdAt);
  return (
    <section className="hy-thread" aria-label={hiyve.name}>
      <header className="hy-thread-head">
        <button type="button" className="hy-icon back" onClick={() => props.actions.select(null)} aria-label={t("web.home.thread.back")}><BackIcon /></button>
        <span className="hy-avatar lg square" style={{ background: "var(--brand-gold-fill)" }} aria-hidden="true">{hiyve.name.slice(0, 1).toUpperCase() || "H"}</span>
        <div className="hy-thread-who"><h1>{hiyve.name}</h1><p>{t("web.hiyve.members", { count: hiyve.members.length })}</p></div>
        <div className="hy-thread-actions">
          <button type="button" className="hy-pill primary" onClick={() => props.actions.openPicker(hiyve.id, "hiy")}>{t("home.actions.hiy")}</button>
          <button type="button" className="hy-pill" onClick={() => props.actions.openPicker(hiyve.id, "ask")}>{t("home.actions.ask")}</button>
        </div>
      </header>
      <ol className="hy-items">
        <li><HiyveMembersCard hiyve={hiyve} props={props} /></li>
        {bills.map((b) => <li key={b.id}><BillCardView bill={b} props={props} /></li>)}
      </ol>
    </section>
  );
}

/** "Who in {name}?": the hiyve's other members, shown when Hiy or Ask starts inside a hiyve (HiyveMemberPicker). */
export function MemberPicker({ hiyve, props }: { hiyve: Hiyve; props: HomeViewProps }): ReactNode {
  const people = hiyveMembersExcept(hiyve, props.state.me.address);
  return (
    <div className="hy-scrim">
      <div className="hy-sheet" role="dialog" aria-modal="true" aria-label={t("hiyve.member.title", { name: hiyve.name })}>
        <header className="hy-sheet-head">
          <button type="button" className="hy-link" onClick={props.actions.closePicker}>{t("common.cancel")}</button>
          <h2>{t("hiyve.member.title", { name: hiyve.name })}</h2>
          <span aria-hidden="true" />
        </header>
        <ul className="hy-faces">
          {people.map((a) => (
            <li key={a}><button type="button" className="hy-row" onClick={() => props.actions.pickMember(a)}><Avatar address={a} name={props.nameOf(a)} /><span className="hy-row-text"><span className="hy-row-name">{displayName(props.nameOf, a)}</span></span></button></li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Start a hiyve: a name and people by @tag (NewHiyveScreen). */
export function NewHiyveSheet({ draft, props }: { draft: NewHiyveState; props: HomeViewProps }): ReactNode {
  const [tag, setTag] = useState("");
  const add = (e: FormEvent): void => {
    e.preventDefault();
    if (tag.trim() !== "") { props.actions.addMember(tag); setTag(""); }
  };
  const submit = (e: FormEvent): void => { e.preventDefault(); props.actions.submitNewHiyve(); };
  return (
    <div className="hy-scrim">
      <form className="hy-sheet" role="dialog" aria-modal="true" aria-label={t("hiyve.create.title")} onSubmit={submit}>
        <header className="hy-sheet-head">
          <button type="button" className="hy-link" onClick={props.actions.closeNewHiyve} disabled={draft.busy}>{t("common.cancel")}</button>
          <h2>{t("hiyve.create.title")}</h2>
          <span aria-hidden="true" />
        </header>
        <input className="hy-field" name="name" maxLength={40} value={draft.name} onChange={(e) => props.actions.setHiyveName(e.target.value)} placeholder={t("hiyve.start.name")} aria-label={t("hiyve.start.name")} disabled={draft.busy} />
        <h3 className="hy-section">{t("hiyve.start.people")}</h3>
        <ul className="hy-members">
          {draft.members.map((m) => (
            <li key={m.address}>
              <Avatar address={m.address} name={m.tag} size="sm" /><span>@{m.tag}</span>
              <button type="button" className="hy-chip-x" onClick={() => props.actions.removeMember(m.address)} aria-label={t("web.hiyve.remove", { name: `@${m.tag}` })} disabled={draft.busy}>×</button>
            </li>
          ))}
        </ul>
        <div className="hy-find">
          <input className="hy-field" name="member" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={22} value={tag} onChange={(e) => setTag(e.target.value)} placeholder={t("hiyve.start.tag")} aria-label={t("hiyve.start.tag")} disabled={draft.busy} onKeyDown={(e) => { if (e.key === "Enter") add(e); }} />
          <button type="button" className="hy-pill" disabled={draft.busy || tag.trim() === ""} onClick={add}>{t("web.hiyve.add")}</button>
        </div>
        <p className="hy-line">{t("hiyve.start.count", { count: draft.members.length + 1, max: 12 })}</p>
        {draft.error !== null && <p className="hy-error" role="alert">{t(draft.error)}</p>}
        <button type="submit" className="hy-pill primary wide" disabled={draft.busy || draft.members.length === 0}>{t("hiyve.create.cta")}</button>
      </form>
    </div>
  );
}

/** Share a bill: what it was for, what I paid, and who shares it (ShareBillScreen). */
export function BillSheet({ sheet, state, props }: { sheet: BillSheetState; state: HomeState; props: HomeViewProps }): ReactNode {
  const hiyve = state.hiyves.find((h) => h.id === sheet.hiyveId);
  const others = hiyve === undefined ? [] : hiyveMembersExcept(hiyve, state.me.address);
  const submit = (e: FormEvent): void => { e.preventDefault(); props.actions.submitBill(); };
  return (
    <div className="hy-scrim">
      <form className="hy-sheet" role="dialog" aria-modal="true" aria-label={t("hiyve.bill.title")} onSubmit={submit}>
        <header className="hy-sheet-head">
          <button type="button" className="hy-link" onClick={props.actions.closeBill} disabled={sheet.busy}>{t("common.cancel")}</button>
          <h2>{t("hiyve.bill.title")}</h2>
          <span aria-hidden="true" />
        </header>
        <input className="hy-field" name="title" maxLength={40} value={sheet.title} onChange={(e) => props.actions.setBillTitle(e.target.value)} placeholder={t("hiyve.bill.what")} aria-label={t("hiyve.bill.what")} disabled={sheet.busy} />
        <input className="hy-field" name="total" inputMode="decimal" autoComplete="off" value={sheet.total} onChange={(e) => props.actions.setBillTotal(e.target.value)} placeholder={t("hiyve.bill.total")} aria-label={t("hiyve.bill.total")} disabled={sheet.busy} />
        <h3 className="hy-section">{t("hiyve.bill.who")}</h3>
        <ul className="hy-members">
          {others.map((a) => (
            <li key={a}>
              <label><input type="checkbox" checked={sheet.owing.includes(a)} onChange={() => props.actions.toggleOwing(a)} disabled={sheet.busy} /> <Avatar address={a} name={props.nameOf(a)} size="sm" /> {displayName(props.nameOf, a)}</label>
            </li>
          ))}
          <li><label><input type="checkbox" checked={sheet.includeMe} onChange={(e) => props.actions.setIncludeMe(e.target.checked)} disabled={sheet.busy} /> {t("web.hiyve.includeMe")}</label></li>
        </ul>
        {sheet.error !== null && <p className="hy-error" role="alert">{t(sheet.error)}</p>}
        <button type="submit" className="hy-pill primary wide" disabled={sheet.busy}>{t("hiyve.bill.cta")}</button>
      </form>
    </div>
  );
}
