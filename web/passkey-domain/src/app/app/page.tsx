import type { Metadata } from "next";
import { Page } from "../../components/Chrome.tsx";
import { MAC_RELEASE_URL, t } from "../../lib/copy.ts";

export const metadata: Metadata = { title: t("web.app.soon.title"), robots: { index: false }, alternates: { canonical: null } };

export default function WebApp() {
  return (
    <Page>
      <main id="main" className="plain">
        <h1>{t("web.app.soon.title")}</h1>
        <p className="note">{t("web.app.soon.body")}</p>
        <div className="actions">
          <a className="button primary" href="/">{t("web.app.soon.back")}</a>
          <a className="button secondary" href={MAC_RELEASE_URL} rel="noopener">{t("web.landing.hero.getMac")}</a>
        </div>
      </main>
    </Page>
  );
}
