import type { Metadata } from "next";
import DesignPreview from "../../components/home/DesignPreview.tsx";
import "../../components/home/home.css";

export const metadata: Metadata = { title: "Hiy design", robots: { index: false }, alternates: { canonical: null } };

export default function DesignPage() {
  return <DesignPreview />;
}
