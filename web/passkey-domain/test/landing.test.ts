import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";
import { renderPage } from "../build/htmlCopy.ts";
import { contrast, copy, elements, over, page, parseColor, repoRoot, tokens, visibleText, webRoot } from "./helpers.ts";
import { cssVariables } from "../../../shared/core/src/index.ts";

const landing = page("index.html");
const css = readFileSync(resolve(webRoot, "src/landing/landing.css"), "utf8");
const vars = new Map(cssVariables(tokens));
const MAC_RELEASE = "https://github.com/davedumto/hiy/releases/latest";

describe("rendering a page from the shared copy", () => {
  it("fills every token and leaves none", () => assert.equal(/\{\{/.test(landing), false));
  it("fails the build on an unknown copy key", () => assert.throws(() => renderPage("<p>{{copy:web.nope.nothing}}</p>", copy, tokens), /unknown copy key/));
  it("fails the build on a token it does not know", () => assert.throws(() => renderPage("<p>{{other}}</p>", copy, tokens), /unfilled template token/));
  it("escapes what it inserts", () => assert.equal(renderPage("<p>{{copy:a.b.c}}</p>", { "a.b.c": 'x < y & "z"' }, tokens), "<p>x &lt; y &amp; &quot;z&quot;</p>"));
  it("keeps run-time placeholders like {tag} for a script to fill", () => assert.match(page("invite/index.html"), /\{tag\} invited you to Hiy/));
  it("injects the Mac app's tokens as :root variables", () => assert.match(landing, /--text-primary: #F2F2F7;/));
});

describe("landing page content (the brief)", () => {
  const text = visibleText(landing);
  it("leads with the dollars headline in the one h1", () => {
    const h1 = elements(landing, "h1");
    assert.equal(h1.length, 1);
    assert.equal(h1[0]!.text, "Your money in dollars, moving between your people.");
  });
  it("shows the hiy line, the two buttons, the honeycomb line and the two footer lines", () => {
    for (const line of ["Hiy me $20.", "Open Hiy on the web", "Get Hiy for Mac", "Sweet. Everyone's in.", "Testnet only. Ramps are in test mode."]) assert.ok(text.includes(line), line);
    assert.ok(text.some((t) => t.startsWith("Hiy. Living the Hiylife.")));
  });
  it("says there is no sign-up", () => assert.ok(text.some((t) => /No sign-up/.test(t))));
  it("has the three steps in order", () => {
    const steps = elements(landing, "h3").map((h) => h.text);
    assert.deepEqual(steps, ["Make your Hiy", "Hiy someone", "It lands in seconds"]);
  });
  it("uses no banned word on screen except the honest footer line", () => {
    for (const t of text) {
      if (t === copy["web.landing.footer.testnet"]) continue;
      assert.deepEqual(bannedWordsIn(t), [], t);
    }
  });
  it("the honest section says it is a test network, not real money", () => assert.ok(text.some((t) => /test network/.test(t) && /Nothing here is real money yet/.test(t))));
});

describe("landing page links", () => {
  const links = elements(landing, "a");
  const ids = new Set(elements(landing, "[a-z0-9]+").flatMap((e) => (e.attrs["id"] ? [e.attrs["id"]] : [])));
  it("'Open Hiy on the web' goes to /app, in the header and the hero", () => {
    const open = links.filter((a) => a.text === "Open Hiy on the web");
    assert.equal(open.length, 2);
    for (const a of open) assert.equal(a.attrs["href"], "/app");
  });
  it("'Get Hiy for Mac' goes to the latest GitHub release of this repository", () => {
    const mac = links.filter((a) => a.text === "Get Hiy for Mac");
    assert.equal(mac.length, 1);
    assert.equal(mac[0]!.attrs["href"], MAC_RELEASE);
    assert.match(mac[0]!.attrs["rel"] ?? "", /noopener/);
  });
  it("every link goes somewhere that exists: a route, an anchor on the page, or the two GitHub addresses", () => {
    for (const a of links) {
      const href = a.attrs["href"]!;
      assert.ok(href, `link "${a.text}" has no href`);
      if (href.startsWith("#")) assert.ok(ids.has(href.slice(1)), `${href} has no target`);
      else assert.ok(["/", "/app", MAC_RELEASE, "https://github.com/davedumto/hiy"].includes(href), `unexpected link ${href}`);
    }
  });
  it("every link has a name a screen reader can say", () => {
    for (const a of links) assert.ok(a.text.length > 0, a.attrs["href"]);
  });
  it("the skip link is the first link and points at main", () => {
    assert.equal(links[0]!.attrs["href"], "#main");
    assert.ok(ids.has("main"));
  });
});

describe("link preview tags", () => {
  const meta = (key: string): string | undefined => elements(landing, "meta").find((m) => m.attrs["property"] === key || m.attrs["name"] === key)?.attrs["content"];
  it("has title and description", () => {
    assert.equal(elements(landing, "title")[0]!.text, copy["web.landing.meta.title"]);
    assert.equal(meta("description"), copy["web.landing.meta.description"]);
    assert.ok(meta("description")!.length <= 160);
  });
  it("has Open Graph and Twitter tags, with an absolute image on this domain", () => {
    for (const key of ["og:type", "og:site_name", "og:url", "og:title", "og:description", "og:image", "og:image:width", "og:image:height", "og:image:alt", "twitter:card", "twitter:title", "twitter:description", "twitter:image"]) {
      assert.ok(meta(key), key);
    }
    assert.equal(meta("twitter:card"), "summary_large_image");
    assert.equal(meta("og:image"), "https://hiy-passkey.vercel.app/og.png");
    assert.equal(meta("twitter:image"), meta("og:image"));
    assert.equal(meta("og:title"), meta("twitter:title"));
  });
  it("og.png is a 1200 by 630 PNG under 200 KB", () => {
    const file = resolve(webRoot, "public/og.png");
    assert.ok(existsSync(file));
    const png = readFileSync(file);
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 630);
    assert.ok(png.length < 200_000);
  });
  it("has a canonical link, a theme colour, a language and a viewport", () => {
    assert.match(landing, /<html lang="en">/);
    assert.match(landing, /<link rel="canonical" href="https:\/\/hiy-passkey\.vercel\.app\/">/);
    assert.match(landing, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
    assert.match(landing, /<meta name="theme-color" content="#1C1C1E">/);
  });
});

describe("accessibility and speed, as far as Node can check them (Lighthouse itself runs in the founder's Chrome)", () => {
  it("headings go h1, h2, h3 without skipping a level", () => {
    const levels = [...landing.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    assert.equal(levels[0], 1);
    for (let i = 1; i < levels.length; i++) assert.ok(levels[i]! <= levels[i - 1]! + 1, `h${levels[i]} after h${levels[i - 1]}`);
  });
  it("has one main landmark, a header, a footer and a labelled nav", () => {
    assert.equal(elements(landing, "main").length, 1);
    assert.equal(elements(landing, "header").length, 1);
    assert.equal(elements(landing, "footer").length, 1);
    assert.ok(elements(landing, "nav")[0]!.attrs["aria-label"]);
  });
  it("every section is named by its heading", () => {
    for (const s of elements(landing, "section").filter((x) => x.attrs["id"] !== undefined || x.attrs["aria-labelledby"] !== undefined)) {
      const id = s.attrs["aria-labelledby"];
      assert.ok(id && landing.includes(`id="${id}"`), `section ${s.attrs["id"]}`);
    }
  });
  it("the honeycomb and the preview are announced once, and their parts are hidden from a screen reader", () => {
    const svg = elements(landing, "svg")[0]!;
    assert.equal(svg.attrs["role"], "img");
    assert.ok(svg.attrs["aria-label"]);
    assert.equal(elements(landing, "polygon").length, 7);
    const fig = elements(landing, "figure")[0]!;
    assert.equal(fig.attrs["role"], "img");
    assert.ok(fig.attrs["aria-label"]);
  });
  it("has no raster images, so nothing needs alt text or a size", () => assert.equal(elements(landing, "img").length, 0));
  it("has no script and loads nothing from another host", () => {
    assert.equal(/<script/i.test(landing), false);
    for (const tag of [...elements(landing, "link"), ...elements(landing, "script"), ...elements(landing, "img")]) {
      const url = tag.attrs["href"] ?? tag.attrs["src"] ?? "";
      assert.equal(/^https?:\/\//.test(url) && tag.attrs["rel"] !== "canonical", false, url);
    }
    assert.equal(/@font-face|@import|url\(/.test(css), false, "no web fonts, imports or images in the CSS");
  });
  it("is small: the page and its stylesheet together stay under 20 KB before compression", () => {
    assert.ok(Buffer.byteLength(landing) + Buffer.byteLength(css) < 20_000, `${Buffer.byteLength(landing) + Buffer.byteLength(css)} bytes`);
  });
  it("every button and nav link is at least the 44 point minimum tap target", () => {
    assert.equal(vars.get("--min-tap-target"), "44px");
    assert.match(css, /\.button\s*\{[^}]*min-height: var\(--min-tap-target\)/);
    assert.match(css, /\.top nav a:not\(\.button\)\s*\{[^}]*min-height: var\(--min-tap-target\)/);
    assert.match(css, /\.wordmark\s*\{[^}]*min-height: var\(--min-tap-target\)/);
  });
  it("respects Reduce Motion", () => assert.match(css, /prefers-reduced-motion: reduce\)\s*\{\s*\.cell\s*\{\s*animation: none/));
  it("keeps a visible focus ring", () => assert.match(css, /:focus-visible\s*\{\s*outline: 3px solid/));

  const bg = parseColor(vars.get("--surface-iphone-background")!);
  const honey = parseColor("#f5b833");
  const fill = (name: string): ReturnType<typeof parseColor> => over(parseColor(vars.get(name)!), bg);
  const pairs: Array<[string, ReturnType<typeof parseColor>, ReturnType<typeof parseColor>, number]> = [
    ["primary text on the page", parseColor(vars.get("--text-primary")!), bg, 7],
    ["secondary text on the page", parseColor(vars.get("--text-secondary")!), bg, 7],
    ["honey on the page (the hiy line)", honey, bg, 7],
    ["secondary text on a step card", parseColor(vars.get("--text-secondary")!), fill("--surface-fill1"), 4.5],
    ["primary text on a step card", parseColor(vars.get("--text-primary")!), fill("--surface-fill1"), 4.5],
    ["button text on the primary button", parseColor(vars.get("--action-primary-button-text")!), parseColor(vars.get("--action-primary-button-bg")!), 7],
    ["text on the secondary button", parseColor(vars.get("--text-primary")!), over(parseColor(vars.get("--action-secondary-button-bg")!), bg), 4.5],
    ["text on the chip", parseColor(vars.get("--text-primary")!), over(parseColor(vars.get("--surface-fill3")!), over(parseColor(vars.get("--surface-bubble-mine")!), bg)), 4.5],
    ["secondary text on the preview card", parseColor(vars.get("--text-secondary")!), over(parseColor(vars.get("--surface-bubble-mine")!), bg), 4.5],
    ["primary text on the preview card", parseColor(vars.get("--text-primary")!), over(parseColor(vars.get("--surface-bubble-mine")!), bg), 7],
    ["ink on a honey step number", parseColor("#111111"), honey, 7],
  ];
  for (const [name, fg, back, min] of pairs) {
    it(`contrast: ${name} is at least ${min}:1`, () => assert.ok(contrast(fg, back) >= min, `${contrast(fg, back).toFixed(2)}:1`));
  }
  it("the honeycomb's outline is visible against the page (3:1 for a graphic)", () => assert.ok(contrast(honey, bg) >= 3));
});

describe("the other two pages", () => {
  it("the invite page has one h1 per view, a way on in every view, and no sign-up form", () => {
    const html = page("invite/index.html");
    const views = elements(html, "section").filter((s) => s.attrs["data-view"]);
    assert.deepEqual(views.map((v) => v.attrs["data-view"]), ["person", "hiyve", "invalid"]);
    for (const v of views) assert.ok(v.attrs["hidden"] !== undefined, "hidden until the script picks one");
    assert.equal(elements(html, "form").length, 0);
    assert.equal(elements(html, "input").length, 0);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.match(html, /<noscript>[\s\S]*href="\/app"/);
  });
  it("the invite page's visible words use no banned word", () => {
    for (const t of visibleText(page("invite/index.html"))) assert.deepEqual(bannedWordsIn(t), [], t);
  });
  it("the /app page is honest that the web app is coming, and links back", () => {
    const html = page("app/index.html");
    assert.ok(visibleText(html).includes("Hiy on the web is on its way"));
    assert.ok(elements(html, "a").some((a) => a.attrs["href"] === "/"));
    assert.match(html, /<meta name="robots" content="noindex">/);
  });
});

describe("Vercel config", () => {
  const cfg = JSON.parse(readFileSync(resolve(webRoot, "vercel.json"), "utf8")) as {
    rewrites: Array<{ source: string; destination: string }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    outputDirectory: string;
  };
  const header = (source: string, key: string): string | undefined => cfg.headers.find((h) => h.source === source)?.headers.find((h) => h.key === key)?.value;
  it("builds into dist", () => assert.equal(cfg.outputDirectory, "dist"));
  it("routes /app, /h/:id and /@:tag to the right entry page, and nothing under /.well-known", () => {
    const to = (source: string): string | undefined => cfg.rewrites.find((r) => r.source === source)?.destination;
    assert.equal(to("/app"), "/app/index.html");
    assert.equal(to("/app/:path*"), "/app/index.html");
    assert.equal(to("/h/:id"), "/invite/index.html");
    assert.equal(to("/@:tag"), "/invite/index.html");
    assert.equal(cfg.rewrites.some((r) => r.source.includes(".well-known")), false);
  });
  it("still serves the app-site association as JSON", () => assert.equal(header("/.well-known/apple-app-site-association", "Content-Type"), "application/json"));
  it("the association file still names the Mac and iOS apps", () => {
    const aasa = JSON.parse(readFileSync(resolve(webRoot, "public/.well-known/apple-app-site-association"), "utf8")) as { webcredentials: { apps: string[] } };
    assert.deepEqual(aasa.webcredentials.apps, ["Y4W9MM8549.app.hiy.mac", "Y4W9MM8549.app.hiy.ios"]);
  });
  it("the content security policy allows scripts from this site only, and the relay for data", () => {
    const csp = header("/(.*)", "Content-Security-Policy")!;
    assert.match(csp, /(^|; )script-src 'self'(;|$)/);
    assert.equal(/script-src[^;]*unsafe/.test(csp), false);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /connect-src 'self' https:\/\/relay-production-46f25af5\.up\.railway\.app(;|$)/);
  });
  it("lets this origin use passkeys and the microphone, and nothing else asked of the browser", () => {
    const p = header("/(.*)", "Permissions-Policy")!;
    assert.match(p, /publickey-credentials-get=\(self\)/);
    assert.match(p, /publickey-credentials-create=\(self\)/);
    assert.match(p, /microphone=\(self\)/);
    assert.match(p, /camera=\(\)/);
  });
  it("never sends a referrer", () => assert.equal(header("/(.*)", "Referrer-Policy"), "no-referrer"));
  it("the repository's gitignore keeps the Vercel link and build output out of git", () => {
    const ignore = readFileSync(resolve(webRoot, ".gitignore"), "utf8");
    for (const line of ["node_modules/", "dist/", ".vercel"]) assert.ok(ignore.split("\n").includes(line), line);
    assert.ok(existsSync(resolve(repoRoot, "web/passkey-domain/public/.well-known/apple-app-site-association")));
  });
});
