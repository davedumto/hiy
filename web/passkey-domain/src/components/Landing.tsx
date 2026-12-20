import type { ReactNode } from "react";
import { MAC_RELEASE_URL, t } from "../lib/copy.ts";
import { AskIcon, CheckIcon, EyeIcon, FingerprintIcon, HiyveIcon, KeyIcon, MicIcon, PlayIcon, SendIcon } from "./icons.tsx";
import { Page } from "./Chrome.tsx";

export function Landing() {
  return (
    <Page sections>
      <main id="main">
        <Hero />
        <Platforms />
        <Features />
        <How />
        <Hiyves />
        <Faq />
        <Closing />
      </main>
    </Page>
  );
}

function Hero() {
  return (
    <section className="hero">
      <div className="glow" aria-hidden="true" />
      <div className="hero-text">
        <p className="eyebrow">{t("web.landing.hero.eyebrow")}</p>
        <h1>{t("web.landing.hero.title")}</h1>
        <p className="lede">{t("web.landing.hero.subtitle")}</p>
        <div className="actions">
          <a className="button primary" href="/app">{t("web.landing.hero.openWeb")}</a>
          <a className="button secondary" href={MAC_RELEASE_URL} rel="noopener">{t("web.landing.hero.getMac")}</a>
        </div>
        <p className="note">{t("web.landing.hero.note")}</p>
      </div>
      <Phone />
    </section>
  );
}

/** A picture of the app, built in CSS: one chat with a hiy sent, a hiy received and a voice note. Announced once, as an image. */
function Phone() {
  return (
    <figure className="phone-wrap" role="img" aria-label={t("web.landing.preview.label")}>
      <div className="phone" aria-hidden="true">
        <div className="phone-notch" />
        <div className="ph-head">
          <span className="avatar">T</span>
          <span className="ph-who"><b>{t("web.landing.mock.name")}</b><small>{t("web.landing.mock.tag")}</small></span>
          <span className="pill filled">{t("web.landing.mock.hiy")}</span>
          <span className="pill">{t("web.landing.mock.ask")}</span>
        </div>
        <div className="ph-body">
          <div className="hiy-card mine">
            <p className="amount">{t("web.landing.preview.sent")}</p>
            <p className="reason">{t("web.landing.preview.note")}</p>
            <span className="chip">{t("web.landing.preview.status")}</span>
          </div>
          <div className="hiy-card theirs">
            <p className="amount">{t("web.landing.mock.received")}</p>
            <p className="reason">{t("web.landing.mock.receivedNote")}</p>
          </div>
          <div className="voice mine">
            <span className="play"><PlayIcon /></span>
            <span className="bars">{[6, 12, 8, 16, 10, 5, 14, 9, 12, 6, 10, 4].map((h, i) => <i key={i} className={`h${h}`} />)}</span>
            <span className="len">{t("web.landing.mock.voiceLength")}</span>
          </div>
        </div>
        <div className="ph-composer">{t("web.landing.mock.composer")}</div>
      </div>
      <span className="float f1"><FingerprintIcon />{t("web.landing.mock.biometric")}</span>
      <span className="float f2"><span className="dot" />{t("web.landing.mock.live")}</span>
    </figure>
  );
}

function Platforms() {
  const items = [t("web.landing.platforms.iphone"), t("web.landing.platforms.android"), t("web.landing.platforms.mac"), t("web.landing.platforms.computer")];
  return (
    <section className="platforms" aria-labelledby="platforms-title">
      <h2 id="platforms-title" className="small-title">{t("web.landing.platforms.title")}</h2>
      <ul>
        {items.map((name) => <li key={name}>{name}</li>)}
      </ul>
    </section>
  );
}

function Features() {
  const items: Array<{ icon: ReactNode; title: string; body: string }> = [
    { icon: <SendIcon />, title: t("web.landing.features.hiy.title"), body: t("web.landing.features.hiy.body") },
    { icon: <AskIcon />, title: t("web.landing.features.ask.title"), body: t("web.landing.features.ask.body") },
    { icon: <MicIcon />, title: t("web.landing.features.voice.title"), body: t("web.landing.features.voice.body") },
    { icon: <HiyveIcon />, title: t("web.landing.features.hiyve.title"), body: t("web.landing.features.hiyve.body") },
    { icon: <KeyIcon />, title: t("web.landing.features.key.title"), body: t("web.landing.features.key.body") },
    { icon: <EyeIcon />, title: t("web.landing.features.clear.title"), body: t("web.landing.features.clear.body") },
  ];
  return (
    <section id="features" className="features" aria-labelledby="features-title">
      <h2 id="features-title">{t("web.landing.features.title")}</h2>
      <ul className="grid">
        {items.map(({ icon, title, body }) => (
          <li key={title} className="feature">
            <span className="feature-icon">{icon}</span>
            <h3>{title}</h3>
            <p>{body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function How() {
  const steps = [
    { title: t("web.landing.how.step1.title"), body: t("web.landing.how.step1.body") },
    { title: t("web.landing.how.step2.title"), body: t("web.landing.how.step2.body") },
    { title: t("web.landing.how.step3.title"), body: t("web.landing.how.step3.body") },
  ];
  return (
    <section id="how" className="how" aria-labelledby="how-title">
      <h2 id="how-title">{t("web.landing.how.title")}</h2>
      <ol className="steps">
        {steps.map(({ title, body }) => (
          <li key={title}>
            <h3>{title}</h3>
            <p>{body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Pointy-top hexagon corners around (cx, cy). */
export function hexPoints(cx: number, cy: number, radius: number): string {
  return [0, 1, 2, 3, 4, 5]
    .map((k) => `${(cx + radius * Math.cos(((30 + 60 * k) * Math.PI) / 180)).toFixed(1)},${(cy + radius * Math.sin(((30 + 60 * k) * Math.PI) / 180)).toFixed(1)}`)
    .join(" ");
}

export const HONEYCOMB_CELLS = 7;
export const HONEYCOMB_FILLED = 5;

function Honeycomb() {
  const r = 40;
  const w = Math.sqrt(3) * r;
  const centres = [[0, 0], ...[0, 60, 120, 180, 240, 300].map((a) => [w * Math.cos((a * Math.PI) / 180), w * Math.sin((a * Math.PI) / 180)] as const)];
  return (
    <svg className="honeycomb" viewBox="0 0 340 300" role="img" aria-label={t("web.landing.hiyves.label")} focusable="false">
      {centres.map(([cx, cy], i) => {
        const filled = i < HONEYCOMB_FILLED;
        return (
          <g key={i} className={filled ? "cell in" : "cell"}>
            <polygon points={hexPoints(170 + cx!, 150 + cy!, r - 3)} />
            {filled && <path className="tick" d={`M${170 + cx! - 9},${150 + cy! + 1} l6,6 l12,-13`} />}
          </g>
        );
      })}
    </svg>
  );
}

function Hiyves() {
  return (
    <section id="hiyves" className="hiyves" aria-labelledby="hiyves-title">
      <div className="hiyves-text">
        <h2 id="hiyves-title">{t("web.landing.hiyves.title")}</h2>
        <p>{t("web.landing.hiyves.body")}</p>
        <p className="sweet">{t("hiyve.settled.title")}</p>
        <p className="example">{t("web.landing.hiyves.example")}</p>
      </div>
      <Honeycomb />
    </section>
  );
}

function Faq() {
  const items = [
    { question: t("web.landing.faq.one.question"), answer: t("web.landing.faq.one.answer") },
    { question: t("web.landing.faq.two.question"), answer: t("web.landing.faq.two.answer") },
    { question: t("web.landing.faq.three.question"), answer: t("web.landing.faq.three.answer") },
    { question: t("web.landing.faq.four.question"), answer: t("web.landing.faq.four.answer") },
  ];
  return (
    <section id="faq" className="faq" aria-labelledby="faq-title">
      <h2 id="faq-title">{t("web.landing.faq.title")}</h2>
      <div className="faq-list">
        {items.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
      <div className="honest" role="note">
        <CheckIcon />
        <div>
          <h3>{t("web.landing.honest.title")}</h3>
          <p>{t("web.landing.honest.body")}</p>
        </div>
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="closing" aria-labelledby="closing-title">
      <div className="glow" aria-hidden="true" />
      <h2 id="closing-title">{t("web.landing.hero.subtitle")}</h2>
      <p>{t("web.landing.cta.body")}</p>
      <div className="actions center">
        <a className="button primary" href="/app">{t("web.landing.hero.openWeb")}</a>
        <a className="button secondary" href={MAC_RELEASE_URL} rel="noopener">{t("web.landing.hero.getMac")}</a>
      </div>
    </section>
  );
}
