import type { ReactNode } from "react";
import "../../components/home/home.css";

/** The signed-in home's styles load with /app only; the landing page and invite pages never carry them. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return children;
}
