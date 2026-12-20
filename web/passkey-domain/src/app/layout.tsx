import type { ReactNode } from "react";
import { tokensCss } from "../lib/copy.ts";
export { metadata, viewport } from "../lib/metadata.ts";
import "./globals.css";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <style dangerouslySetInnerHTML={{ __html: tokensCss }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
