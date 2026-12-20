import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import type { DesignTokens } from "../../shared/core/src/index.ts";
import { renderPage } from "./build/htmlCopy.ts";

const root = import.meta.dirname;
const copy = JSON.parse(readFileSync(resolve(root, "../../shared/copy/en.json"), "utf8")) as Record<string, string>;
const tokens = JSON.parse(readFileSync(resolve(root, "../../ios/Packages/HiyKit/Sources/HiyMacUI/Resources/colors.json"), "utf8")) as DesignTokens;

/** Words and colours come from the repo's shared files, not from this folder. */
function hiyPages(): Plugin {
  return { name: "hiy-pages", transformIndexHtml: { order: "pre", handler: (html) => renderPage(html, copy, tokens) } };
}

export default defineConfig({
  root,
  plugins: [hiyPages()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: { input: { main: resolve(root, "index.html"), app: resolve(root, "app/index.html"), invite: resolve(root, "invite/index.html") } },
  },
  server: { fs: { allow: [resolve(root, "../..")] } },
});
