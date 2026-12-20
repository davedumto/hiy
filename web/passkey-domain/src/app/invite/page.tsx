import type { Metadata } from "next";
import { InviteView } from "../../components/InviteView.tsx";
import { Page } from "../../components/Chrome.tsx";
import { t } from "../../lib/copy.ts";

export const metadata: Metadata = { title: t("web.invite.hiyve.title"), description: t("web.invite.hiyve.body"), robots: { index: false }, alternates: { canonical: null } };

export default function Invite() {
  return (
    <Page>
      <main id="main" className="plain">
        <InviteView />
      </main>
    </Page>
  );
}
