"use client";
/** The hero's try-it card: pick a person, an amount and a reason, then hiy or ask. It plays out on the phone beside it, with demo money. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { DEFAULT_AMOUNT_TEXT, DEFAULT_REASON, FALLBACK_AMOUNT_CENTS, FALLBACK_REASON, MAX_REASON_LENGTH, PEOPLE, TRY_PEOPLE } from "./demoContent.ts";
import { amountText, fill, money, parseAmount } from "./demo.ts";
import { getDemo } from "./demoStore.ts";
import type { TryLabels } from "./labels.ts";

/** Time between pressing the button and the pill landing on the phone. */
const FLY_MS = 380;

export function HeroTry({ labels }: { labels: TryLabels }) {
  const [target, setTarget] = useState<string>(TRY_PEOPLE[0]);
  const [amount, setAmount] = useState(DEFAULT_AMOUNT_TEXT);
  const [reason, setReason] = useState(DEFAULT_REASON);
  const [status, setStatus] = useState(labels.demo);
  const hiyButton = useRef<HTMLButtonElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  function play(kind: "hiy" | "ask", button: HTMLButtonElement | null): void {
    const demo = getDemo();
    const cents = parseAmount(amount) || FALLBACK_AMOUNT_CENTS;
    const why = reason.trim() || FALLBACK_REASON;
    demo.touch();
    if (button) demo.fx.fly?.(kind === "hiy" ? `${money(cents)} → ${target}` : `${labels.ask} ${money(cents)}`, button);
    timers.current.push(window.setTimeout(() => (kind === "hiy" ? demo.send(target, cents, why) : demo.ask(target, cents, why)), FLY_MS));
    setStatus(kind === "hiy" ? fill(labels.sentStatus, { name: target, amount: money(cents) }) : fill(labels.askStatus, { amount: money(cents) }));
  }
  const pick = (name: string): void => { setTarget(name); getDemo().setWho(name); };
  const submit = (e: FormEvent): void => { e.preventDefault(); play("hiy", hiyButton.current); };

  return (
    <form className="try" autoComplete="off" onSubmit={submit}>
      <div className="row" role="group" aria-label={labels.who}>
        <span className="lab">{labels.title}</span>
        {TRY_PEOPLE.map((name) => (
          <button key={name} type="button" className="chip" aria-pressed={name === target} onClick={() => pick(name)}>
            <span className="av" style={{ background: PEOPLE[name]!.colour }}>{PEOPLE[name]!.letter}</span>{name}
          </button>
        ))}
      </div>
      <div className="fields">
        <label><span className="lab block">{labels.amount}</span>
          <input inputMode="decimal" value={amount} aria-label={labels.amount} onChange={(e) => setAmount(e.target.value)}
            onBlur={() => { const cents = parseAmount(amount); setAmount(cents ? amountText(cents) : DEFAULT_AMOUNT_TEXT); }} />
        </label>
        <label><span className="lab block">{labels.reason}</span>
          <input value={reason} maxLength={MAX_REASON_LENGTH} aria-label={labels.reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
      <div className="go">
        <button ref={hiyButton} className="btn" type="submit">{labels.hiy} ↵</button>
        <button ref={askButton} className="btn ghost" type="button" onClick={() => play("ask", askButton.current)}>{labels.ask}</button>
      </div>
      <p className="status" aria-live="polite">{status}</p>
    </form>
  );
}
