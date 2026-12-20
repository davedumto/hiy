import type { Metadata } from "next";
import AppRoot from "../../components/app/AppRoot.tsx";
import { Page } from "../../components/Chrome.tsx";
import { t } from "../../lib/copy.ts";

export const metadata: Metadata = { title: t("common.brand"), robots: { index: false }, alternates: { canonical: null } };

export default function WebApp() {
  return (
    <Page>
      <AppRoot />
    </Page>
  );
}
