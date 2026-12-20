import type { Metadata } from "next";
import SelfCheck from "../../selfcheck/SelfCheckPage.tsx";

export const metadata: Metadata = { title: "Hiy self-check", robots: { index: false }, alternates: { canonical: null } };

export default function SelfCheckPage() {
  return <SelfCheck />;
}
