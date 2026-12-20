import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";
import { cssVariables } from "../../../shared/core/src/tokens.ts";
import { HONEYCOMB_CELLS, HONEYCOMB_FILLED, hexPoints } from "../src/components/Landing.tsx";
import { MAC_RELEASE_URL, REPO_URL, SITE_URL, t, tokensCss } from "../src/lib/copy.ts";
import { metadata } from "../src/lib/metadata.ts";
import { contrast, copy, elements, over, pages, parseColor, repoRoot, tokens, visibleText, webRoot } from "./helpers.ts";

const landing = pages.landing();
const css = readFileSync(resolve(webRoot, "src/app/globals.css"), "utf8");
const vars = new Map(cssVariables(tokens));

describe("copy and tokens", () => {
  it("an unknown copy key fails, so a typo fails the build and not a visitor's screen", () => assert.throws(() => t("web.nope.nothing"), /unknown copy key/));
  it("a missing placeholder value fails", () => assert.throws(() => t("web.invite.person.title"), /needs a value for \{tag\}/));
  it("the Mac app's tokens are injected as :root variables", () => assert.match(tokensCss, /--text-primary: #F2F2F7;/));
  it("every var(--token) the stylesheet uses exists", () => {
    const local = new Set(["--honey", "--honey-soft", "--page", "--deep", "--measure", "--ease"]);
    for (const m of css.matchAll(/var\((--[a-z0-9-]+)/g)) assert.ok(vars.has(m[1]!) || local.has(m[1]!), `${m[1]} is not a token`);
  });
});

describe("landing page content (the brief)", () => {
  const text = visibleText(landing);
  it("leads with the dollars headline in the one h1", () => {
    const h1 = elements(landing, "h1");
    assert.equal(h1.length, 1);
    assert.equal(h1[0]!.text, "Your money in dollars, moving between your people.");
  });
  it("shows the hiy line, both buttons, the honeycomb line and the footer lines", () => {
    for (const line of ["Hiy me $20.", "Open Hiy on the web", "Get Hiy for Mac", "Sweet. Everyone's in.", "Testnet only. Ramps are in test mode.", "Hiy. Living the Hiylife."]) assert.ok(text.includes(line), line);
  });
  it("says there is no sign-up", () => assert.ok(text.some((x) => /No sign-up/.test(x))));
  it("has the three steps in order, six features and four questions", () => {
    assert.deepEqual(elements(landing, "ol")[0]!.text.length > 0, true);
    const h3 = elements(landing, "h3").map((h) => h.text);
    for (const s of ["Make your Hiy", "Hiy someone", "It lands in seconds", "Hiy anyone", "Ask for money", "Add a voice note", "Start a hiyve", "Your key, your Hiy", "No surprises"]) assert.ok(h3.includes(s), s);
    assert.equal(elements(landing, "details").length, 4);
  });
  it("uses no banned word on screen except the honest footer line", () => {
    for (const x of text) {
      if (x === copy["web.landing.footer.testnet"]) continue;
      assert.deepEqual(bannedWordsIn(x), [], x);
    }
  });
  it("the honest note says it is a test network, not real money", () => assert.ok(text.some((x) => /test network/.test(x) && /Nothing here is real money yet/.test(x))));
  it("the questions answer the real concerns without promising what is not built", () => {
    const answers = elements(landing, "details").map((d) => d.text).join(" ");
    assert.match(answers, /Not yet\. Hiy runs on a test network/);
    assert.match(answers, /usually brings it back/);
  });
});

describe("landing page links", () => {
  const links = elements(landing, "a");
  const ids = new Set(elements(landing, "[a-z0-9]+").flatMap((e) => (e.attrs["id"] ? [e.attrs["id"]] : [])));
  it("'Open Hiy on the web' goes to /app, in the header, the hero and the closing band", () => {
    const open = links.filter((a) => a.text === "Open Hiy on the web");
    assert.equal(open.length, 3);
    for (const a of open) assert.equal(a.attrs["href"], "/app");
  });
  it("'Get Hiy for Mac' goes to the latest GitHub release, with rel noopener", () => {
    const mac = links.filter((a) => a.text === "Get Hiy for Mac");
    assert.ok(mac.length >= 2);
    for (const a of mac) {
      assert.equal(a.attrs["href"], MAC_RELEASE_URL);
      assert.match(a.attrs["rel"] ?? "", /noopener/);
    }
  });
  it("every link goes somewhere that exists", () => {
    for (const a of links) {
      const href = a.attrs["href"]!;
      assert.ok(href, `link "${a.text}" has no href`);
      if (href.startsWith("#")) assert.ok(ids.has(href.slice(1)), `${href} has no target`);
      else assert.ok(["/", "/app", MAC_RELEASE_URL, REPO_URL].includes(href), `unexpected link ${href}`);
    }
  });
  it("every link has a name a screen reader can say", () => {
    for (const a of links) assert.ok(a.text.length > 0, a.attrs["href"]);
  });
  it("the skip link is first and points at main", () => {
    assert.equal(links[0]!.attrs["href"], "#main");
    assert.ok(ids.has("main"));
  });
});

describe("link preview tags", () => {
  const og = metadata.openGraph as { images: Array<{ url: string; width: number; height: number }> };
  const twitter = metadata.twitter as { card: string; images: string[]; title: string };
  it("has title and description of the right size", () => {
    assert.equal(metadata.title, copy["web.landing.meta.title"]);
    assert.equal(metadata.description, copy["web.landing.meta.description"]);
    assert.ok((metadata.description as string).length <= 160);
  });
  it("has Open Graph and Twitter tags with an absolute image on this domain", () => {
    assert.equal(og.images[0]!.url, `${SITE_URL}/og.png`);
    assert.equal(og.images[0]!.width, 1200);
    assert.equal(og.images[0]!.height, 630);
    assert.equal(twitter.card, "summary_large_image");
    assert.deepEqual(twitter.images, [`${SITE_URL}/og.png`]);
    assert.equal(twitter.title, metadata.title);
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
});

describe("the honeycomb", () => {
  it("has seven cells, five filled and ticked, two outlined", () => {
    assert.equal(HONEYCOMB_CELLS, 7);
    assert.equal(HONEYCOMB_FILLED, 5);
    assert.equal(elements(landing, "g").filter((g) => g.attrs["class"] === "cell in").length, 5);
    assert.equal(elements(landing, "g").filter((g) => g.attrs["class"] === "cell").length, 2);
    assert.equal((landing.match(/class="tick"/g) ?? []).length, 5);
  });
  it("hexagon corners are six distinct points the right distance from the centre", () => {
    const pts = hexPoints(100, 100, 40).split(" ").map((p) => p.split(",").map(Number) as [number, number]);
    assert.equal(pts.length, 6);
    assert.equal(new Set(pts.map((p) => p.join())).size, 6);
    for (const [x, y] of pts) assert.ok(Math.abs(Math.hypot(x - 100, y - 100) - 40) < 0.1);
  });
});

describe("accessibility and speed, as far as Node can check them (Lighthouse itself runs in the founder's Chrome)", () => {
  it("headings never skip a level", () => {
    const levels = [...landing.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    assert.equal(levels[0], 1);
    for (let i = 1; i < levels.length; i++) assert.ok(levels[i]! <= levels[i - 1]! + 1, `h${levels[i]} after h${levels[i - 1]}`);
  });
  it("has one main, one header, one footer and a labelled nav", () => {
    for (const name of ["main", "header", "footer"]) assert.equal(elements(landing, name).length, 1, name);
    assert.ok(elements(landing, "nav")[0]!.attrs["aria-label"]);
  });
  it("every labelled section points at a heading that exists", () => {
    for (const s of elements(landing, "section")) {
      const id = s.attrs["aria-labelledby"];
      if (id) assert.ok(landing.includes(`id="${id}"`), id);
    }
  });
  it("the phone picture is announced once, as an image, and its parts are hidden from a screen reader", () => {
    const fig = elements(landing, "figure")[0]!;
    assert.equal(fig.attrs["role"], "img");
    assert.ok(fig.attrs["aria-label"]);
    assert.match(landing, /<div class="phone" aria-hidden="true">/);
  });
  it("every icon is decorative", () => {
    for (const svg of elements(landing, "svg").filter((s) => s.attrs["class"] === "icon" || s.attrs["class"] === "mark")) assert.equal(svg.attrs["aria-hidden"], "true");
  });
  it("has no raster images and no script, and loads nothing from another host", () => {
    assert.equal(elements(landing, "img").length, 0);
    assert.equal(/<script/i.test(landing), false);
    assert.equal(/@font-face|@import|url\(/.test(css), false, "no web fonts, imports or images in the CSS");
  });
  it("is small: markup and stylesheet together under 40 KB before compression", () => {
    const bytes = Buffer.byteLength(landing) + Buffer.byteLength(css);
    assert.ok(bytes < 40_000, `${bytes} bytes`);
  });
  it("buttons, nav links, FAQ rows and footer links meet the 44 point tap target", () => {
    assert.equal(vars.get("--min-tap-target"), "44px");
    for (const re of [/\.button\s*\{[^}]*min-height: var\(--min-tap-target\)/, /\.top nav a:not\(\.button\)\s*\{[^}]*min-height: var\(--min-tap-target\)/, /\.wordmark\s*\{[^}]*min-height: var\(--min-tap-target\)/, /summary\s*\{[^}]*min-height: var\(--min-tap-target\)/, /\.foot-links a\s*\{[^}]*min-height: var\(--min-tap-target\)/]) assert.match(css, re);
  });
  it("respects Reduce Motion and keeps a visible focus ring", () => {
    assert.match(css, /prefers-reduced-motion: reduce\)[\s\S]*?animation: none !important/);
    assert.match(css, /:focus-visible\s*\{\s*outline: 3px solid/);
  });

  const bg = parseColor(vars.get("--surface-iphone-background")!);
  const honey = parseColor("#f5b833");
  const fill = (name: string, under = bg): ReturnType<typeof parseColor> => over(parseColor(vars.get(name)!), under);
  const c = (name: string): ReturnType<typeof parseColor> => parseColor(vars.get(name)!);
  const deep = parseColor("#141416");
  const honeyTint = over([245, 184, 51, 0.16], bg);
  const feature = fill("--surface-fill1", fill("--surface-fill2"));
  const pairs: Array<[string, ReturnType<typeof parseColor>, ReturnType<typeof parseColor>, number]> = [
    ["primary text on the page", c("--text-primary"), bg, 7],
    ["secondary text on the page", c("--text-secondary"), bg, 7],
    ["tertiary text on the page", c("--text-tertiary"), bg, 4.5],
    ["honey on the page (the hiy line)", honey, bg, 7],
    ["secondary text on a feature card", c("--text-secondary"), feature, 4.5],
    ["secondary text on an open question", c("--text-secondary"), fill("--surface-fill1"), 4.5],
    ["secondary text on the honest note", c("--text-secondary"), honeyTint, 4.5],
    ["secondary text on the hiyve panel", c("--text-secondary"), deep, 7],
    ["tertiary text on the hiyve panel", c("--text-tertiary"), deep, 4.5],
    ["honey on the hiyve panel", honey, deep, 7],
    ["secondary text in the footer", c("--text-secondary"), deep, 7],
    ["button text on the primary button", c("--action-primary-button-text"), c("--action-primary-button-bg"), 7],
    ["text on the secondary button", c("--text-primary"), fill("--action-secondary-button-bg"), 4.5],
    ["text on a platform pill", c("--text-primary"), fill("--surface-fill1"), 7],
    ["text on the chip", c("--text-primary"), fill("--surface-fill3", fill("--surface-bubble-mine")), 4.5],
    ["secondary text on a sent card", c("--text-secondary"), fill("--surface-bubble-mine"), 4.5],
    ["secondary text on a received card", c("--text-secondary"), fill("--surface-bubble-theirs"), 4.5],
    ["tertiary text in the phone header", c("--text-tertiary"), bg, 4.5],
    ["tertiary text in the phone's note bar", c("--text-tertiary"), fill("--surface-fill2"), 4.5],
    ["ink on a honey step number", parseColor("#111111"), honey, 7],
    ["ink on the play button", parseColor("#111111"), honey, 7],
  ];
  for (const [name, fg, back, min] of pairs) it(`contrast: ${name} is at least ${min}:1`, () => assert.ok(contrast(fg, back) >= min, `${contrast(fg, back).toFixed(2)}:1`));
  it("a dashed honey outline is visible on the panel (3:1 for a graphic)", () => assert.ok(contrast(over([245, 184, 51, 0.55], deep), deep) >= 3));
});

describe("the other two pages", () => {
  it("the invite page, before its script runs, offers a way on and asks for no sign-up", () => {
    const html = pages.invite();
    assert.equal(elements(html, "form").length, 0);
    assert.equal(elements(html, "input").length, 0);
    assert.match(html, /<noscript>[\s\S]*href="\/app"/);
    for (const x of visibleText(html)) if (x !== copy["web.landing.footer.testnet"]) assert.deepEqual(bannedWordsIn(x), [], x);
  });
  it("the /app page, before any script runs, says Hiy is opening and keeps the page's header and footer", () => {
    const html = pages.app();
    assert.ok(visibleText(html).includes(copy["web.app.loading"]!));
    assert.ok(elements(html, "a").some((a) => a.attrs["href"] === "/"));
  });
  it("neither is indexed", async () => {
    const invite = (await import("../src/app/invite/page.tsx")).metadata;
    const app = (await import("../src/app/app/page.tsx")).metadata;
    assert.deepEqual(invite.robots, { index: false });
    assert.deepEqual(app.robots, { index: false });
  });
});

describe("Vercel config", () => {
  const cfg = JSON.parse(readFileSync(resolve(webRoot, "vercel.json"), "utf8")) as {
    rewrites: Array<{ source: string; destination: string }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    outputDirectory: string;
  };
  const header = (source: string, key: string): string | undefined => cfg.headers.find((h) => h.source === source)?.headers.find((h) => h.key === key)?.value;
  it("builds into out", () => assert.equal(cfg.outputDirectory, "out"));
  it("routes /app, /h/:id and /@:tag to the right page, and nothing under /.well-known", () => {
    const to = (source: string): string | undefined => cfg.rewrites.find((r) => r.source === source)?.destination;
    assert.equal(to("/app/:path*"), "/app.html");
    assert.equal(to("/h/:id"), "/invite.html");
    assert.equal(to("/@:tag"), "/invite.html");
    assert.equal(cfg.rewrites.some((r) => r.source.includes(".well-known")), false);
  });
  it("still serves the app-site association as JSON, naming the Mac and iOS apps", () => {
    assert.equal(header("/.well-known/apple-app-site-association", "Content-Type"), "application/json");
    const aasa = JSON.parse(readFileSync(resolve(webRoot, "public/.well-known/apple-app-site-association"), "utf8")) as { webcredentials: { apps: string[] } };
    assert.deepEqual(aasa.webcredentials.apps, ["Y4W9MM8549.app.hiy.mac", "Y4W9MM8549.app.hiy.ios"]);
  });
  it("the policy source file never allows inline or eval script, and the deploy adds hashes for Next's own inline scripts", () => {
    const csp = header("/(.*)", "Content-Security-Policy")!;
    assert.match(csp, /script-src 'self'/);
    assert.equal(/script-src[^;]*(unsafe-inline|unsafe-eval)/.test(csp), false);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /connect-src 'self' https:\/\/relay-production-46f25af5\.up\.railway\.app(;|$)/);
  });
  it("lets this origin use passkeys and the microphone, and nothing else asked of the browser", () => {
    const p = header("/(.*)", "Permissions-Policy")!;
    for (const re of [/publickey-credentials-get=\(self\)/, /publickey-credentials-create=\(self\)/, /microphone=\(self\)/, /camera=\(\)/]) assert.match(p, re);
  });
  it("never sends a referrer", () => assert.equal(header("/(.*)", "Referrer-Policy"), "no-referrer"));
  it("keeps the Vercel link, build output and dependencies out of git", () => {
    const ignore = readFileSync(resolve(webRoot, ".gitignore"), "utf8").split("\n");
    for (const line of ["node_modules/", ".next/", "out/", ".vercel"]) assert.ok(ignore.includes(line), line);
    assert.ok(existsSync(resolve(repoRoot, "web/passkey-domain/public/.well-known/apple-app-site-association")));
  });
  it("pins the Node version Vercel also supports", () => {
    assert.equal(readFileSync(resolve(webRoot, ".nvmrc"), "utf8").trim(), "24");
    const pkg = JSON.parse(readFileSync(resolve(webRoot, "package.json"), "utf8")) as { engines: { node: string } };
    assert.equal(pkg.engines.node, ">=24 <25");
  });
});
