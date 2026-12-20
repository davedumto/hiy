import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DesignTokens } from "../../../shared/core/src/index.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactElement } from "react";
import { Landing } from "../src/components/Landing.tsx";
import App from "../src/app/app/page.tsx";
import Invite from "../src/app/invite/page.tsx";

export const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const repoRoot = resolve(webRoot, "../..");
export const copy = JSON.parse(readFileSync(resolve(repoRoot, "shared/copy/en.json"), "utf8")) as Record<string, string>;
export const tokens = JSON.parse(readFileSync(resolve(repoRoot, "ios/Packages/HiyKit/Sources/HiyMacUI/Resources/colors.json"), "utf8")) as DesignTokens;


/** Visible text of an HTML page: text nodes with tags removed, scripts and styles dropped, entities decoded. */
export function visibleText(html: string): string[] {
  const body = html.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  return [...body.matchAll(/>([^<>]+)</g)].map((m) => decode(m[1]!.trim())).filter(Boolean);
}

export function decode(text: string): string {
  return text.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export interface Tag { name: string; attrs: Record<string, string>; text: string }
/** Every `<name ...>text</name>` (or void) element, with its attributes. Enough for these pages; not a general parser. */
export function elements(html: string, name: string): Tag[] {
  const out: Tag[] = [];
  for (const m of html.matchAll(new RegExp(`<${name}\\b([^>]*)>(?:([\\s\\S]*?)</${name}>)?`, "gi"))) {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[a[1]!] = decode(a[2] ?? "");
    out.push({ name, attrs, text: decode((m[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()) });
  }
  return out;
}

/** The attributes of every opening `<name ...>` tag, including ones nested inside other tags of the same name (which `elements` skips). */
export function openTags(html: string, name: string): Array<Record<string, string>> {
  return [...html.matchAll(new RegExp(`<${name}\\b([^>]*)>`, "gi"))].map((m) => {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[a[1]!] = decode(a[2] ?? "");
    return attrs;
  });
}

// ---- colour contrast (WCAG 2.x) -------------------------------------------------------------------------------------------------
export type Rgba = [number, number, number, number];
export function parseColor(text: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(text);
  if (hex) return [parseInt(hex[1]!.slice(0, 2), 16), parseInt(hex[1]!.slice(2, 4), 16), parseInt(hex[1]!.slice(4), 16), 1];
  const rgba = /^rgba?\(([^)]*)\)$/.exec(text);
  if (rgba) {
    const [r, g, b, a = "1"] = rgba[1]!.split(",").map((s) => s.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  throw new Error(`cannot read colour ${text}`);
}
export function over(top: Rgba, under: Rgba): Rgba {
  const a = top[3];
  return [0, 1, 2].map((i) => Math.round(top[i]! * a + under[i]! * (1 - a))).concat([1]) as Rgba;
}
const lin = (v: number): number => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const luminance = ([r, g, b]: Rgba): number => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
export function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The pages as the server renders them (before any script runs). */
const render = (el: ReactElement): string => renderToStaticMarkup(el);
export const pages = {
  landing: (): string => render(createElement(Landing)),
  app: (): string => render(createElement(App)),
  invite: (): string => render(createElement(Invite)),
};
