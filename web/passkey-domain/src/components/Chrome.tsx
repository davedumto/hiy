import type { ReactNode } from "react";
import { MAC_RELEASE_URL, REPO_URL, t } from "../lib/copy.ts";

/** The header every page shares. `sections` shows the landing page's anchor links. */
export function Header({ sections = false }: { sections?: boolean }) {
  return (
    <header className="top">
      <a className="wordmark" href="/">
        <Mark />Hiy
      </a>
      <nav aria-label="Sections">
        {sections && (
          <>
            <a href="#how">{t("web.landing.nav.how")}</a>
            <a href="#hiyves">{t("web.landing.nav.hiyves")}</a>
            <a href="#faq">{t("web.landing.nav.faq")}</a>
          </>
        )}
        <a className="button small" href="/app">{t("web.landing.hero.openWeb")}</a>
      </nav>
    </header>
  );
}

/** The Hiy mark: one honey cell. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true" focusable="false">
      <polygon points="27,16 21.5,25.5 10.5,25.5 5,16 10.5,6.5 21.5,6.5" fill="var(--honey)" />
    </svg>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <div className="foot-inner">
        <p className="foot-brand"><Mark />{t("web.join.footer")}</p>
        <p>{t("web.landing.footer.testnet")}</p>
        <p className="foot-links">
          <a href={MAC_RELEASE_URL} rel="noopener">{t("web.landing.hero.getMac")}</a>
          <a href={REPO_URL} rel="noopener">{t("web.landing.footer.source")}</a>
        </p>
      </div>
    </footer>
  );
}

export function SkipLink() {
  return <a className="skip" href="#main">{t("web.landing.skip")}</a>;
}

export function Page({ sections, children }: { sections?: boolean; children: ReactNode }) {
  return (
    <>
      <SkipLink />
      <Header sections={sections === true} />
      {children}
      <Footer />
    </>
  );
}
