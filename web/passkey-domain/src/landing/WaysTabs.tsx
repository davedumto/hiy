"use client";
/** "Everything you do with money": three tabs (Hiy, Ask, Hiyves). Choosing one plays it on the phone beside it and lights its three steps. */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { WAY_SCRIPTS } from "./demoContent.ts";
import { getDemo } from "./demoStore.ts";
import type { WayId, WayView } from "./labels.ts";

/** When each step lights up after a tab is chosen, in ms. The third waits for what the phone is showing to finish. */
const LIGHT_AT: Readonly<Record<WayId, readonly [number, number, number]>> = { hiy: [100, 700, 1100], ask: [100, 700, 2400], hiyve: [100, 700, 2700] };

function play(id: WayId): void {
  const demo = getDemo();
  demo.touch();
  if (id === "hiy") demo.send(WAY_SCRIPTS.hiy.to, WAY_SCRIPTS.hiy.cents, WAY_SCRIPTS.hiy.why);
  else if (id === "ask") demo.ask(WAY_SCRIPTS.ask.to, WAY_SCRIPTS.ask.cents, WAY_SCRIPTS.ask.why);
  else demo.runHiyve();
}

export function WaysTabs({ ways, label }: { ways: WayView[]; label: string }) {
  const [index, setIndex] = useState(0);
  const [lit, setLit] = useState(0);
  const timers = useRef<number[]>([]);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  function choose(i: number): void {
    const way = ways[i]!;
    timers.current.forEach(clearTimeout);
    setIndex(i); setLit(0);
    play(way.id);
    timers.current = LIGHT_AT[way.id].map((ms, step) => window.setTimeout(() => setLit(step + 1), ms));
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = (index + (e.key === "ArrowRight" ? 1 : ways.length - 1)) % ways.length;
    choose(next);
    tabs.current[next]?.focus();
  }
  return (
    <>
      <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
        {ways.map((w, i) => (
          <button key={w.id} ref={(el) => { tabs.current[i] = el; }} className="tab" role="tab" id={`tab-${w.id}`} type="button"
            aria-selected={i === index} aria-controls={`pane-${w.id}`} tabIndex={i === index ? 0 : -1} onClick={() => choose(i)}>{w.tab}</button>
        ))}
      </div>
      {/* All three panels are in the page; only the chosen one shows. */}
      {ways.map((w, i) => (
        <div key={w.id} className="pane" id={`pane-${w.id}`} role="tabpanel" aria-labelledby={`tab-${w.id}`} hidden={i !== index}>
          <h3>{w.title}</h3>
          <p>{w.body}</p>
          <div className="steps">
            {w.steps.map((step, k) => (<div key={step} className={i === index && k < lit ? "on" : undefined}><b>{k + 1}</b><span>{step}</span></div>))}
          </div>
        </div>
      ))}
    </>
  );
}
