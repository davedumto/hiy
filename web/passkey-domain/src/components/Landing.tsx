import { MAC_RELEASE_URL, REPO_URL, t } from "../lib/copy.ts";
import { CheckIcon } from "./icons.tsx";
import { SkipLink } from "./Chrome.tsx";
import { HeroTry } from "../landing/HeroTry.tsx";
import { LandingScene } from "../landing/LandingScene.tsx";
import { WaysTabs } from "../landing/WaysTabs.tsx";
import { screenLabels, tryLabels, ways } from "../landing/labels.ts";

/**
 * The landing page. The words are the app's own (shared/copy/en.json); the layout and the 3D phone and laptop are the design in
 * /hiy-landing. Everything a visitor reads is in the HTML before any script runs; the demo, the tabs and the 3D layer come after.
 * Sections, top to bottom: hero (with a try-it card), the ways to use Hiy, the Mac (scroll-driven), questions, and the close. Every call to action is one of the two: open Hiy on the web, or get Hiy for Mac.
 */
export function Landing() {
  return (
    <div className="lp">
      <SkipLink />
      <Nav />
      <main id="main">
        <Hero />
        <Ways />
        <MacSection />
        <Faq />
        <Closing />
      </main>
      <LandingFooter />
      <LandingScene labels={screenLabels()} />
    </div>
  );
}

function OpenWeb({ className = "btn" }: { className?: string }) {
  return <a className={className} href="/app">{t("web.landing.hero.openWeb")}</a>;
}
function GetMac({ className = "btn ghost" }: { className?: string }) {
  return <a className={className} href={MAC_RELEASE_URL} rel="noopener">{t("web.landing.hero.getMac")}</a>;
}

function Nav() {
  return (
    <nav id="lp-nav" aria-label="Sections">
      <div className="wrap">
        <a className="wm" href="/">{t("common.brand")}</a>
        <div className="links">
          <a href="#ways">{t("web.landing.nav.how")}</a>
          <a href="#faq">{t("web.landing.nav.faq")}</a>
        </div>
        <OpenWeb />
      </div>
    </nav>
  );
}

function Hero() {
  return (
    <section className="hero" id="top">
      <div className="wrap">
        <div>
          <p className="eyebrow">{t("web.landing.hero.eyebrow")}</p>
          <h1>{t("web.landing.hero.title")}</h1>
          <p className="say">{t("web.landing.hero.subtitle")}</p>
          <div className="cta-row"><OpenWeb /><GetMac /></div>
          <p className="note">{t("web.landing.hero.note")}</p>
          <HeroTry labels={tryLabels()} />
        </div>
        <div className="stage" data-stage="hero" data-ry="-0.32" role="img" aria-label={t("web.landing.stage.phone")}>
          <p className="hint" aria-hidden="true">{t("web.landing.stage.hint")}</p>
        </div>
      </div>
    </section>
  );
}

function Ways() {
  return (
    <section className="ways" id="ways" aria-labelledby="ways-title">
      <div className="wrap">
        <div className="stage" data-stage="ways" data-ry="0.34" role="img" aria-label={t("web.landing.stage.ways")}>
          <p className="hint" aria-hidden="true">{t("web.landing.stage.hint")}</p>
        </div>
        <div>
          <h2 id="ways-title">{t("web.landing.features.title")}</h2>
          <WaysTabs ways={ways()} label={t("web.landing.ways.label")} />
        </div>
      </div>
    </section>
  );
}

/** The scroll-driven laptop. The header, the four buttons and the stage are the elements the 3D layer finds by id and class. */
function MacSection() {
  const platforms = [t("web.landing.platforms.iphone"), t("web.landing.platforms.android"), t("web.landing.platforms.mac"), t("web.landing.platforms.computer")];
  return (
    <section className="every" id="everywhere" aria-labelledby="platforms-title">
      <div className="pin">
        <div className="stage macstage" id="macstage" role="img" aria-label={t("web.landing.stage.mac")} />
        <div className="head">
          <div className="wrap">
            <div>
              <h2 id="platforms-title">{t("web.landing.platforms.title")}</h2>
              <ul className="plat">{platforms.map((name) => <li key={name}>{name}</li>)}</ul>
            </div>
            <div className="side">
              <p>{t("web.landing.faq.two.answer")}</p>
              <GetMac />
            </div>
          </div>
        </div>
        <div className="ctrl" role="group" aria-label={t("web.landing.mac.controls")}>
          <button className="chip" type="button" id="m-open" aria-pressed="false">{t("menu.item.open")}</button>
          <button className="chip" type="button" id="m-hiy" aria-pressed="false">{t("home.actions.hiy")}</button>
          <button className="chip" type="button" id="m-exp" aria-pressed="false">{t("home.window.expand")}</button>
          <button className="chip" type="button" id="m-col" aria-pressed="false">{t("home.window.collapse")}</button>
        </div>
      </div>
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
      <div className="wrap">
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
      </div>
    </section>
  );
}

function Closing() {
  return (
    <section className="get" id="get" aria-labelledby="closing-title">
      <div className="wrap">
        <div>
          <h2 id="closing-title">{t("web.landing.hero.subtitle")}</h2>
          <p>{t("web.landing.cta.body")}</p>
          <div className="cta"><OpenWeb /><GetMac /></div>
        </div>
      </div>
      <div className="giant" aria-hidden="true">{t("common.brand")}</div>
    </section>
  );
}

function LandingFooter() {
  return (
    <footer>
      <div className="wrap">
        <span>{t("web.join.footer")}</span>
        <span>{t("web.landing.footer.testnet")}</span>
        <span className="links">
          <a href={MAC_RELEASE_URL} rel="noopener">{t("web.landing.hero.getMac")}</a>
          <a href={REPO_URL} rel="noopener">{t("web.landing.footer.source")}</a>
        </span>
      </div>
      <div className="wrap credits"><span>{t("web.landing.footer.credits")}</span></div>
    </footer>
  );
}
