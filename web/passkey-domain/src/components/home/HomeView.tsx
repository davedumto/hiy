"use client";
/**
 * The signed-in home. One component tree, two shapes: on a phone it is the menu bar popover (one column: the balance and the
 * faces, or one thread, full screen); on a wide screen it is the expanded window (the faces on the left, the thread on the
 * right). CSS chooses; the markup is the same. Component names follow docs/design/components.md.
 * Pure: the same state and props give the same page, so Node tests read it.
 */
import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { AmountProblem } from "../../home/amount.ts";
import { type HomeState, type SheetState } from "../../home/controller.ts";
import { Avatar, PicturesContext, StatusChip, displayName, type HomeViewProps } from "./parts.tsx";
import { MoneyPanel } from "./MoneyViews.tsx";
import { BillSheet, HiyveThread, MemberPicker, NewHiyveSheet } from "./HiyveViews.tsx";
import { paidForLine, previewText, shortTime } from "../../home/preview.ts";
import { askStatusKey, billOfHiy, hiyStatus, hiyvePreview, type AskItem, type Face, type HiyItem, type ThreadItem } from "../../home/threads.ts";
import { clock } from "../../home/voice.ts";
import { t } from "../../lib/copy.ts";
import { dollars, dollarsToCents, formatReadAt } from "../../wallet/format.ts";
import { BackIcon, BackspaceIcon, GearIcon, HiyveIcon, MicIcon, PlayIcon, StopIcon } from "../icons.tsx";
import type { HomeActions } from "./types.ts";

export { Avatar, StatusChip, displayName, type HomeViewProps };

// --- the balance, always on screen (BalanceHeader) ---------------------------------------------------------------------

export function BalanceHeader({ state, now, actions }: { state: HomeState; now: number; actions?: HomeActions }): ReactNode {
  const b = state.balance;
  return (
    <section className="hy-balance" aria-label={t("balance.header.label")}>
      <p className="hy-balance-label">{t("balance.header.label")}</p>
      <p className="hy-balance-amount" aria-live="polite" title={b.kind === "loading" || b.kind === "unavailable" ? undefined : dollars(b.balance)}>
        {b.kind === "loading" ? <span className="hy-skeleton" aria-label={t("balance.header.updating")} /> : b.kind === "unavailable" ? t("web.app.balance.unavailable") : dollarsToCents(b.balance)}
      </p>
      {b.kind === "stale" && <p className="hy-balance-note">{t("web.app.balance.stale")} · {t("balance.header.asOf", { time: formatReadAt(b.readAt, now) })}</p>}
      {!state.online && <p className="hy-balance-note" role="status">{t("web.app.offline")}</p>}
      <span className="hy-badge" title={t("balance.header.testMode")}>{t("balance.header.testMode")}</span>
      {actions !== undefined && (
        <div className="hy-balance-actions">
          <button type="button" className="hy-pill primary" onClick={() => actions.openPanel("receive")}>{t("balance.actions.addMoney")}</button>
          <button type="button" className="hy-pill" onClick={() => actions.openPanel("cashOut")}>{t("balance.actions.cashOut")}</button>
        </div>
      )}
    </section>
  );
}

// --- the list of faces (ConversationRow) -------------------------------------------------------------------------------

function ConversationRow({ face, props, selected }: { face: Face; props: HomeViewProps; selected: boolean }): ReactNode {
  const name = displayName(props.nameOf, face.address);
  return (
    <li>
      <button type="button" className="hy-row" aria-current={selected ? "true" : undefined} onClick={() => props.actions.select(face.address)}>
        <Avatar address={face.address} name={props.nameOf(face.address)} />
        <span className="hy-row-text">
          <span className="hy-row-top"><span className="hy-row-name">{name}</span><span className="hy-row-time">{shortTime(face.lastAtMs, props.now)}</span></span>
          <span className="hy-row-line">{previewText(face, name, (tx) => billOfHiy(tx, props.state.hiyves, props.state.bills))}</span>
        </span>
      </button>
    </li>
  );
}

function UnlockCard({ actions, busy }: { actions: HomeActions; busy: boolean }): ReactNode {
  return (
    <section className="hy-unlock">
      <h2>{t("web.home.unlock.title")}</h2>
      <p>{t("web.home.unlock.body", { biometric: t("web.app.biometric") })}</p>
      <button type="button" className="hy-pill primary" disabled={busy} onClick={actions.unlock}>{t("web.home.unlock.cta")}</button>
    </section>
  );
}

function Finder({ state, actions }: { state: HomeState; actions: HomeActions }): ReactNode {
  const [text, setText] = useState("");
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (text.trim() !== "") actions.find(text);
  };
  return (
    <form className="hy-find" onSubmit={submit} role="search" aria-label={t("web.home.find.title")}>
      <input className="hy-field" name="find" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={22} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("web.home.find.placeholder")} aria-label={t("web.home.find.title")} aria-invalid={state.finder.error !== null} />
      <button type="submit" className="hy-pill" disabled={state.finder.busy || text.trim() === ""}>{t("web.home.find.cta")}</button>
      {state.finder.error !== null && <p className="hy-error" role="alert">{t(state.finder.error, { tag: text.trim().replace(/^@/, "") })}</p>}
    </form>
  );
}

function Sidebar({ props }: { props: HomeViewProps }): ReactNode {
  const { state, actions } = props;
  const selected = state.selected?.kind === "face" ? state.selected.address : null;
  return (
    <aside className="hy-side" aria-label={t("home.list.title")}>
      <div className="hy-bar">
        <span className="hy-wordmark">{t("common.brand")}</span>
        <details className="hy-menu">
          <summary aria-label={t("web.home.menu.label")}><GearIcon /></summary>
          <div className="hy-menu-card" role="menu">
            <button type="button" role="menuitem" onClick={actions.toggleSound}>{props.soundOn ? t("web.home.sounds.on") : t("web.home.sounds.off")}</button>
            <button type="button" role="menuitem" onClick={actions.shareTag}>{t("home.actions.share")}</button>
            <button type="button" role="menuitem" onClick={() => actions.openPanel("receive")}>{t("receive.outside.title")}</button>
            <button type="button" role="menuitem" onClick={() => actions.openPanel("picture")}>{t("web.home.menu.picture")}</button>
          </div>
        </details>
        <span className="hy-me" title={state.me.tag === null ? "" : `@${state.me.tag}`}><Avatar address={state.me.address} name={state.me.tag} size="sm" /></span>
      </div>
      <BalanceHeader state={state} now={props.now} actions={actions} />
      {!state.sessionOpen && <UnlockCard actions={actions} busy={false} />}
      <Finder state={state} actions={actions} />
      {state.listError !== null && <p className="hy-error" role="alert">{t(state.listError)}</p>}
      <h2 className="hy-section">{t("home.list.title")}</h2>
      {state.hiyves.length > 0 && (
        <ul className="hy-faces hiyves" aria-label={t("hiy.send.section.hiyves")}>
          {state.hiyves.map((h) => {
            const bills = state.bills[h.id] ?? [];
            const p = hiyvePreview(bills);
            const open = state.selected?.kind === "hiyve" && state.selected.id === h.id;
            return (
              <li key={h.id}>
                <button type="button" className="hy-row" aria-current={open ? "true" : undefined} onClick={() => actions.openHiyve(h.id)}>
                  <span className="hy-avatar md" style={{ background: "var(--brand-gold-fill)" }} aria-hidden="true">{h.name.slice(0, 1).toUpperCase() || "H"}</span>
                  <span className="hy-row-text">
                    <span className="hy-row-top"><span className="hy-row-name">{h.name}</span></span>
                    <span className="hy-row-line">{bills.length === 0 ? t("web.hiyve.members", { count: h.members.length }) : t("home.list.preview.hiyve", { settled: dollarsToCents(p.settled), total: dollarsToCents(p.total) })}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {props.faces.length === 0 && state.hiyves.length === 0 ? (
        <p className="hy-empty">{state.loaded ? (state.me.tag === null ? t("home.list.empty") : t("home.empty.title", { tag: state.me.tag })) : t("web.app.loading")}</p>
      ) : (
        <ul className="hy-faces">{props.faces.map((f) => <ConversationRow key={f.address} face={f} props={props} selected={selected === f.address} />)}</ul>
      )}
      {state.sessionOpen && (
        <button type="button" className="hy-row start" onClick={actions.openNewHiyve}>
          <span className="hy-avatar md ring" aria-hidden="true"><HiyveIcon /></span>
          <span className="hy-row-text"><span className="hy-row-name">{t("home.actions.hiyve")}</span><span className="hy-row-line">{t("home.actions.hiyve.body")}</span></span>
        </button>
      )}
      {state.notMember && <p className="hy-error" role="alert">{t("web.hiyve.notMember")}</p>}
    </aside>
  );
}

// --- one thread --------------------------------------------------------------------------------------------------------

/** The play button, bars and length of a voice note (VoiceNoteCard). */
export function VoiceNoteCard({ id, durationMs, props }: { id: string; durationMs: number; props: Pick<HomeViewProps, "actions" | "voice"> }): ReactNode {
  const playing = props.voice.playing === id;
  const loading = props.voice.loading === id;
  // The same note always draws the same bars: a fixed shape from its id, not a measurement.
  const bars = Array.from({ length: 24 }, (_, i) => 5 + ((id.charCodeAt(i % id.length) * (i + 3)) % 17));
  return (
    <button type="button" className={`hy-voice${playing ? " playing" : ""}`} onClick={() => props.actions.playVoice(id)} aria-label={`${playing ? t("voice.note.stop") : t("voice.note.play")}. ${t("voice.card.label", { duration: clock(durationMs) })}`} aria-busy={loading}>
      <span className="hy-voice-play">{playing ? <StopIcon /> : <PlayIcon />}</span>
      <span className="hy-voice-bars" aria-hidden="true">{bars.map((h, i) => <i key={i} style={{ height: `${h}px` }} />)}</span>
      <span className="hy-voice-time">{loading ? t("web.voice.loading") : clock(durationMs)}</span>
    </button>
  );
}

/** "Details" under a card: the other side's account and the transaction hash. The only place either appears. */
export function CardDetails({ txHash, tag }: { txHash: string | null; tag: string | null }): ReactNode {
  return (
    <details className="hy-details">
      <summary>{t("details.card.title")}</summary>
      <dl>
        {tag !== null && <><dt>{t("details.card.tag")}</dt><dd>@{tag}</dd></>}
        {txHash !== null && <><dt>{t("details.card.transaction")}</dt><dd className="mono">{txHash}</dd></>}
      </dl>
    </details>
  );
}

function HiyCardView({ item, face, props }: { item: HiyItem; face: Face; props: HomeViewProps }): ReactNode {
  const name = displayName(props.nameOf, face.address);
  const status = hiyStatus(item);
  const forBill = billOfHiy(item.hiy.txHash, props.state.hiyves, props.state.bills);
  const statusText = status === "sending" ? t("common.sending") : status === "sent" ? t("hiy.card.sent") : t("hiy.card.received");
  return (
    <article className={`hy-card hiy${item.mine ? " mine" : ""}`}>
      <p className="hy-card-amount">{dollars(item.hiy.amount)}</p>
      <p className="hy-card-title">{forBill !== null ? paidForLine(item.mine, name, forBill) : item.mine ? t("hiy.card.sentTitle", { name }) : t("hiy.card.receivedTitle", { name })}</p>
      {item.hiy.reason !== "" && <p className="hy-card-note">{item.hiy.reason}</p>}
      {item.hiy.voice !== null && <VoiceNoteCard id={item.hiy.voice.id} durationMs={item.hiy.voice.durationMs} props={props} />}
      <footer className="hy-card-foot"><StatusChip>{statusText}</StatusChip><time>{shortTime(item.atMs, props.now)}</time></footer>
      <CardDetails txHash={item.hiy.txHash} tag={props.nameOf(face.address)} />
    </article>
  );
}

function AskCardView({ item, face, props }: { item: AskItem; face: Face; props: HomeViewProps }): ReactNode {
  const name = displayName(props.nameOf, face.address);
  const { ask } = item;
  const working = props.state.working.includes(ask.id);
  return (
    <article className="hy-card ask">
      <p className="hy-card-amount">{dollars(ask.amount)}</p>
      <p className="hy-card-title">{item.mine ? t("ask.card.mine", { name }) : t("ask.card.theirs", { name })}</p>
      {ask.reason !== "" && <p className="hy-card-note">{ask.reason}</p>}
      <footer className="hy-card-foot">
        <StatusChip>{t(askStatusKey(item), { name })}</StatusChip>
        <time>{shortTime(item.atMs, props.now)}</time>
      </footer>
      {ask.state === "open" && !item.mine && (
        <div className="hy-card-actions">
          <button type="button" className="hy-pill primary" disabled={working} onClick={() => props.actions.payAsk(ask)}>{t("ask.action.pay", { amount: dollars(ask.amount) })}</button>
          <button type="button" className="hy-pill" disabled={working} onClick={() => props.actions.declineAsk(ask)}>{t("common.decline")}</button>
        </div>
      )}
      {ask.state === "open" && item.mine && (
        <div className="hy-card-actions"><button type="button" className="hy-link" disabled={working} onClick={() => props.actions.cancelAsk(ask)}>{t("ask.action.cancel")}</button></div>
      )}
      <CardDetails txHash={ask.paidTxHash} tag={props.nameOf(face.address)} />
    </article>
  );
}

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

function dayLabel(atMs: number, now: number): string {
  if (sameDay(atMs, now)) return t("common.today");
  if (sameDay(atMs, now - 86_400_000)) return t("common.yesterday");
  return new Date(atMs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Thread({ face, props }: { face: Face; props: HomeViewProps }): ReactNode {
  const { actions, state } = props;
  const name = displayName(props.nameOf, face.address);
  const tag = props.nameOf(face.address);
  const self = face.address === state.me.address;
  let lastDay = "";
  return (
    <section className="hy-thread" aria-label={name}>
      <header className="hy-thread-head">
        <button type="button" className="hy-icon back" onClick={() => actions.select(null)} aria-label={t("web.home.thread.back")}><BackIcon /></button>
        <Avatar address={face.address} name={tag} size="lg" />
        <div className="hy-thread-who"><h1>{self ? t("common.me") : name}</h1><p>{self ? t("home.thread.subtitle.me") : tag === null ? t("home.thread.subtitle.person") : t("home.thread.subtitle.tag", { tag })}</p></div>
        {!self && (
          <div className="hy-thread-actions">
            <button type="button" className="hy-pill primary" onClick={() => actions.openSheet(face.address, "hiy")}>{t("home.actions.hiy")}</button>
            <button type="button" className="hy-pill" onClick={() => actions.openSheet(face.address, "ask")}>{t("home.actions.ask")}</button>
          </div>
        )}
      </header>
      {face.items.length === 0 ? (
        <p className="hy-empty">{t("web.home.thread.empty", { name })}</p>
      ) : (
        <ol className="hy-items">
          {face.items.map((item: ThreadItem) => {
            const label = dayLabel(item.atMs, props.now);
            const heading = label === lastDay ? null : label;
            lastDay = label;
            return (
              <li key={`${item.kind}:${item.id}`}>
                {heading !== null && <p className="hy-day">{heading}</p>}
                {item.kind === "hiy" ? <HiyCardView item={item} face={face} props={props} /> : <AskCardView item={item} face={face} props={props} />}
              </li>
            );
          })}
        </ol>
      )}
      {state.listError !== null && <p className="hy-error" role="alert">{t(state.listError)}</p>}
    </section>
  );
}

// --- the amount sheet (AmountSheet, ModePicker, VoiceButton) -----------------------------------------------------------

const KEYPAD: Array<{ key: "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "0" | "." | "back"; label: string }> = [
  { key: "1", label: "1" }, { key: "2", label: "2" }, { key: "3", label: "3" },
  { key: "4", label: "4" }, { key: "5", label: "5" }, { key: "6", label: "6" },
  { key: "7", label: "7" }, { key: "8", label: "8" }, { key: "9", label: "9" },
  { key: ".", label: "." }, { key: "0", label: "0" }, { key: "back", label: "" },
];

const PROBLEM_TEXT: Record<Exclude<AmountProblem, null | "zero">, string> = {
  insufficient: "hiy.send.amount.insufficient",
  self: "hiy.send.amount.self",
};

function AmountSheet({ sheet, props }: { sheet: SheetState; props: HomeViewProps }): ReactNode {
  const { actions } = props;
  const name = displayName(props.nameOf, sheet.to);
  const locked = sheet.lockedAmount !== null;
  const busy = sheet.busy !== "idle";
  const typed = sheet.text === "" ? t("amount.sheet.placeholder") : `$${sheet.text}`;
  const shown = locked ? dollars(sheet.lockedAmount!) : typed;
  const problem = props.sheetProblem;
  const ready = problem === null && !busy;
  const bal = props.state.balance;
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).tagName === "INPUT") return;
    if (e.key === "Escape") actions.closeSheet();
    else if (e.key === "Enter") { if (ready) actions.submit(); }
    else if (e.key === "Backspace") actions.key("back");
    else if (/^[0-9.]$/.test(e.key)) actions.key(e.key as "0");
  };
  const title = sheet.mode === "ask" ? t("ask.sheet.title", { name }) : t("hiy.send.amount.title", { name });
  const line = sheet.error !== null
    ? t(sheet.error)
    : problem !== null && problem !== "zero"
      ? t(PROBLEM_TEXT[problem])
      : sheet.mode === "hiy" ? t("hiy.send.fee") : "";
  const hasProblem = sheet.error !== null || (problem !== null && problem !== "zero");
  return (
    <div className="hy-scrim" onKeyDown={onKey}>
      <div className="hy-sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header className="hy-sheet-head">
          <button type="button" className="hy-link" onClick={actions.closeSheet} disabled={busy}>{t("common.cancel")}</button>
          <h2>{title}</h2>
          <span aria-hidden="true" />
        </header>
        {sheet.askId === null && sheet.billId === null && (
          <div className="hy-mode" role="group" aria-label={t("web.sheet.mode")}>
            <button type="button" className={sheet.mode === "hiy" ? "on" : ""} aria-pressed={sheet.mode === "hiy"} disabled={busy} onClick={() => actions.setMode("hiy")}>{t("amount.sheet.modeHiy")}</button>
            <button type="button" className={sheet.mode === "ask" ? "on" : ""} aria-pressed={sheet.mode === "ask"} disabled={busy} onClick={() => actions.setMode("ask")}>{t("amount.sheet.modeAsk")}</button>
          </div>
        )}
        <p className={`hy-amount${sheet.text === "" && !locked ? " empty" : ""}`} aria-live="polite">{shown}</p>
        <p className={`hy-line${hasProblem ? " bad" : ""}`} role={hasProblem ? "alert" : undefined}>{line}</p>
        {sheet.mode === "hiy" && bal.kind !== "loading" && bal.kind !== "unavailable" && <p className="hy-honey-chip">{t("balance.header.label")} · {dollars(bal.balance)}</p>}
        <input className="hy-field" name="reason" maxLength={280} value={sheet.reason} readOnly={locked && sheet.reason !== ""} disabled={busy} onChange={(e) => actions.setReason(e.target.value)} placeholder={t("amount.sheet.reason")} aria-label={t("amount.sheet.reason")} />
        {sheet.mode === "hiy" && <VoiceButton sheet={sheet} props={props} />}
        {!locked && (
          <div className="hy-keypad" role="group" aria-label={t("amount.sheet.placeholder")}>
            {KEYPAD.map((k) => (
              <button key={k.key} type="button" disabled={busy} onClick={() => actions.key(k.key)} aria-label={k.key === "back" ? t("hiy.send.amount.delete") : k.key === "." ? t("hiy.send.amount.point") : k.label}>
                {k.key === "back" ? <BackspaceIcon /> : k.label}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="hy-pill primary wide" disabled={!ready} onClick={actions.submit}>
          {busy ? t("web.sheet.sending") : sheet.mode === "ask" ? t("amount.sheet.confirmAsk", { name }) : t("web.sheet.confirmHiy", { biometric: t("web.app.biometric") })}
        </button>
      </div>
    </div>
  );
}

/** Hold to record, let go to keep (VoiceButton). A kept note shows as a chip with its length and a way to remove it. */
function VoiceButton({ sheet, props }: { sheet: SheetState; props: HomeViewProps }): ReactNode {
  const { actions, voice } = props;
  const recording = voice.recorder === "recording";
  return (
    <div className="hy-voice-slot">
      {sheet.voice !== null ? (
        <p className="hy-chip honey">
          <MicIcon /> {t("voice.chip.label", { duration: clock(sheet.voice.durationMs) })}
          <button type="button" className="hy-chip-x" onClick={actions.removeVoice} aria-label={t("voice.chip.remove")} disabled={sheet.busy !== "idle"}>×</button>
        </p>
      ) : (
        <button
          type="button"
          className={`hy-record${recording ? " on" : ""}`}
          disabled={sheet.busy !== "idle"}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); actions.voiceStart(); }}
          onPointerUp={actions.voiceEnd}
          onPointerCancel={actions.voiceEnd}
          onContextMenu={(e) => e.preventDefault()}
          aria-pressed={recording}
        >
          <MicIcon /> {recording ? t("voice.record.status") : t("amount.sheet.voice")}
        </button>
      )}
      {voice.problem !== null && <p className="hy-error" role="alert">{t(voice.problem)}</p>}
    </div>
  );
}

// --- the moment after a send (SuccessWave) -----------------------------------------------------------------------------

function SuccessWave({ props }: { props: HomeViewProps }): ReactNode {
  const s = props.state.success!;
  const name = displayName(props.nameOf, s.to);
  return (
    <div className="hy-success" role="status" aria-live="polite">
      <span className="hy-wave" aria-hidden="true"><i /><i /><i /></span>
      <p className="hy-success-title">{s.mode === "ask" ? t("ask.sent.title", { name, amount: dollars(s.amount) }) : t("hiy.send.success.title", { name, amount: dollars(s.amount) })}</p>
      {s.mode === "ask" && <p className="hy-success-body">{t("ask.sent.body")}</p>}
      {s.voice && <p className="hy-success-body">{t("hiy.send.success.voice")}</p>}
      <button type="button" className="hy-pill" onClick={props.actions.dismissSuccess}>{t("web.success.close")}</button>
    </div>
  );
}

// --- the whole screen --------------------------------------------------------------------------------------------------

export function HomeView(props: HomeViewProps): ReactNode {
  const { state } = props;
  const sel = state.selected;
  const hiyve = sel !== null && sel.kind === "hiyve" ? state.hiyves.find((h) => h.id === sel.id) ?? null : null;
  const face = sel !== null && sel.kind === "face" ? props.faces.find((f) => f.address === sel.address) ?? { address: sel.address, items: [], lastAtMs: 0 } : null;
  return (
    <PicturesContext.Provider value={state.pictures}>
    <main id="main" className="hy-home" data-pane={face === null && hiyve === null ? "list" : "thread"}>
      <Sidebar props={props} />
      <div className="hy-main">
        {face !== null ? <Thread face={face} props={props} /> : hiyve !== null ? <HiyveThread hiyve={hiyve} props={props} /> : <p className="hy-pick">{t("web.home.find.title")}</p>}
      </div>
      {props.notice != null && <p className="hy-toast" role="status">{props.notice}</p>}
      {state.newHiyve !== null && <NewHiyveSheet draft={state.newHiyve} props={props} />}
      {state.billSheet !== null && <BillSheet sheet={state.billSheet} state={state} props={props} />}
      {state.picker !== null && state.hiyves.some((h) => h.id === state.picker!.hiyveId) && <MemberPicker hiyve={state.hiyves.find((h) => h.id === state.picker!.hiyveId)!} props={props} />}
      {state.panel !== null && <MoneyPanel panel={state.panel} state={state} actions={props.actions} />}
      {state.sheet !== null && <AmountSheet sheet={state.sheet} props={props} />}
      {state.success !== null && <SuccessWave props={props} />}
    </main>
    </PicturesContext.Provider>
  );
}

