import type { Metadata, Viewport } from "next";
import { SITE_URL, t } from "./copy.ts";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: t("web.landing.meta.title"),
  description: t("web.landing.meta.description"),
  alternates: { canonical: "/" },
  manifest: "/manifest.webmanifest",
  icons: { icon: "/favicon.svg", apple: "/apple-touch-icon.png" },
  openGraph: {
    type: "website",
    siteName: "Hiy",
    url: SITE_URL + "/",
    title: t("web.landing.meta.title"),
    description: t("web.landing.meta.description"),
    images: [{ url: SITE_URL + "/og.png", width: 1200, height: 630, alt: t("web.landing.hero.title") }],
  },
  twitter: { card: "summary_large_image", title: t("web.landing.meta.title"), description: t("web.landing.meta.description"), images: [SITE_URL + "/og.png"] },
};
export const viewport: Viewport = { themeColor: "#1C1C1E", width: "device-width", initialScale: 1 };
