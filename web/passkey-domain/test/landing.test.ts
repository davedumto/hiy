import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";
import { cssVariables } from "../../../shared/core/src/tokens.ts";
import { MAC_RELEASE_URL, REPO_URL, SITE_URL, t, tokensCss } from "../src/lib/copy.ts";
import { metadata } from "../src/lib/metadata.ts";
import { contrast, copy, elements, openTags, over, pages, parseColor, repoRoot, tokens, visibleText, webRoot } from "./helpers.ts";

const landing = pages.landing();
const css = readFileSync(resolve(webRoot, "src/app/globals.css"), "utf8");
const lpCss = readFileSync(resolve(webRoot, "src/landing/landing.css"), "utf8");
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

describe("the landing stylesheet", () => {
  const rootRule = /\.lp\{([^}]*)\}/.exec(lpCss)![1]!;
  const defined = new Map([...rootRule.matchAll(/(--[a-z-]+):([^;]+)/g)].map((m) => [m[1]!, m[2]!.trim()]));
  it("has balanced braces, so one slip cannot switch off every rule after it", () => {
    const code = lpCss.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(code.split("{").length, code.split("}").length);
  });
  it("defines every variable it uses on .lp", () => {
    for (const m of lpCss.matchAll(/var\((--[a-z0-9-]+)/g)) assert.ok(defined.has(m[1]!), `${m[1]} is not defined`);
  });
  /** The selector lists of every rule in a stylesheet, looking inside @media blocks. */
  function selectors(source: string): string[] {
    const out: string[] = [];
    let i = 0;
    while (i < source.length) {
      const open = source.indexOf("{", i);
      if (open < 0) break;
      let depth = 1, k = open + 1;
      while (depth && k < source.length) { depth += source[k] === "{" ? 1 : source[k] === "}" ? -1 : 0; k++; }
      const head = source.slice(i, open).trim();
      if (head.startsWith("@media")) out.push(...selectors(source.slice(open + 1, k - 1)));
      else if (!head.startsWith("@keyframes")) out.push(head);
      i = k;
    }
    return out;
  }
  it("keeps every rule under .lp, so nothing leaks into the invite page or the app", () => {
    const all = selectors(lpCss.replace(/\/\*[\s\S]*?\*\//g, ""));
    assert.ok(all.length > 100, `${all.length} rules`);
    const loose = all.filter((sel) => sel.split(",").some((one) => !/^(\.lp\b|html:has\(\.lp\)|\.fly|\.toast|\.fallback)/.test(one.trim())));
    assert.deepEqual(loose, []);
  });
  it("uses no web fonts, no italics and no gradients (the design's rules)", () => {
    assert.equal(/@font-face|@import|url\(|gradient\(|font-style:\s*italic/.test(lpCss), false);
  });
});

describe("landing page content (the brief)", () => {
  const text = visibleText(landing);
  it("leads with the dollars headline in the one h1", () => {
    const h1 = elements(landing, "h1");
    assert.equal(h1.length, 1);
    assert.equal(h1[0]!.text, "Your money in dollars, moving between your people.");
  });
  it("shows the hiy line, both buttons and the footer lines", () => {
    for (const line of ["Hiy me $20.", "Open Hiy on the web", "Get Hiy for Mac", "Testnet only. Ramps are in test mode.", "Hiy. Living the Hiylife."]) assert.ok(text.includes(line), line);
    assert.equal(text.filter((x) => x === "Hiy me $20.").length, 2, "the hiy line is said in the hero and again in the close");
  });
  it("says there is no sign-up", () => assert.ok(text.some((x) => /No sign-up/.test(x))));
  it("has the three tabs' words (Hiy anyone, Ask for money, Start a hiyve) and four questions", () => {
    const h3 = elements(landing, "h3").map((h) => h.text);
    for (const x of ["Hiy anyone", "Ask for money", "Start a hiyve"]) assert.ok(h3.includes(x), x);
    assert.equal(elements(landing, "details").length, 4);
  });
  it("uses no banned word on screen except the footer lines that may name the test network", () => {
    for (const x of text) {
      if (x === copy["web.landing.footer.testnet"] || x === copy["web.landing.footer.credits"]) continue;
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
  it("'Open Hiy on the web' goes to /app, in the nav, the hero and the close", () => {
    const open = links.filter((a) => a.text === "Open Hiy on the web");
    assert.equal(open.length, 3);
    for (const a of open) assert.equal(a.attrs["href"], "/app");
  });
  it("'Get Hiy for Mac' goes to the latest GitHub release, with rel noopener: hero, Mac section, close and footer", () => {
    const mac = links.filter((a) => a.text === "Get Hiy for Mac");
    assert.equal(mac.length, 4);
    for (const a of mac) {
      assert.equal(a.attrs["href"], MAC_RELEASE_URL);
      assert.match(a.attrs["rel"] ?? "", /noopener/);
    }
  });
  it("those two are the only calls to action: every button-shaped link is one of them", () => {
    for (const a of links.filter((x) => /\bbtn\b/.test(x.attrs["class"] ?? ""))) assert.ok(["Open Hiy on the web", "Get Hiy for Mac"].includes(a.text), a.text);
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

describe("accessibility and speed, as far as Node can check them (Lighthouse itself runs in the founder's Chrome)", () => {
  it("headings never skip a level", () => {
    const levels = [...landing.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    assert.equal(levels[0], 1);
    for (let i = 1; i < levels.length; i++) assert.ok(levels[i]! <= levels[i - 1]! + 1, `h${levels[i]} after h${levels[i - 1]}`);
  });
  it("has one main, one footer and a labelled nav, and no second header", () => {
    for (const name of ["main", "footer", "nav"]) assert.equal(elements(landing, name).length, 1, name);
    assert.equal(elements(landing, "header").length, 0);
    assert.ok(elements(landing, "nav")[0]!.attrs["aria-label"]);
  });
  it("every labelled section points at a heading that exists", () => {
    for (const s of elements(landing, "section")) {
      const id = s.attrs["aria-labelledby"];
      if (id) assert.ok(landing.includes(`id="${id}"`), id);
    }
  });
  it("the 3D phone and laptop are announced as pictures with a name, and the drawing surface is hidden from a screen reader", () => {
    const stages = openTags(landing, "div").filter((d) => /\bstage\b/.test(d["class"] ?? ""));
    assert.equal(stages.length, 3);
    for (const s of stages) { assert.equal(s["role"], "img"); assert.ok(s["aria-label"]); }
    assert.equal(elements(landing, "canvas")[0]!.attrs["aria-hidden"], "true");
  });
  it("the tabs are a real tab set: three tabs, three panels, one shown, each panel named by its tab", () => {
    const tabs = elements(landing, "button").filter((b) => b.attrs["role"] === "tab");
    assert.equal(tabs.length, 3);
    assert.deepEqual(tabs.map((t) => t.attrs["aria-selected"]), ["true", "false", "false"]);
    const panels = openTags(landing, "div").filter((d) => d["role"] === "tabpanel");
    assert.equal(panels.length, 3);
    assert.deepEqual(panels.map((p) => "hidden" in p), [false, true, true]);
    for (const tab of tabs) assert.ok(panels.some((p) => p["aria-labelledby"] === tab.attrs["id"] && p["id"] === tab.attrs["aria-controls"]));
  });
  it("every icon is decorative", () => {
    for (const svg of elements(landing, "svg").filter((s) => s.attrs["class"] === "icon" || s.attrs["class"] === "mark")) assert.equal(svg.attrs["aria-hidden"], "true");
  });
  it("has no raster images and no script before hydration, and loads nothing from another host", () => {
    assert.equal(elements(landing, "img").length, 0);
    assert.equal(/<script/i.test(landing), false);
    assert.equal(/@font-face|@import|url\(/.test(css), false, "no web fonts, imports or images in the shared CSS");
  });
  it("the first load is small: the words, both stylesheets, and none of the 3D code", () => {
    const bytes = Buffer.byteLength(landing) + Buffer.byteLength(css) + Buffer.byteLength(lpCss);
    assert.ok(bytes < 60_000, `${bytes} bytes`);
    const scene = readFileSync(resolve(webRoot, "src/landing/LandingScene.tsx"), "utf8");
    assert.match(scene, /import\("\.\/screens\.js"\)/);
    assert.match(scene, /import\("\.\/scene\.js"\)/);
    for (const file of ["components/Landing.tsx", "landing/LandingScene.tsx", "landing/WaysTabs.tsx"]) {
      assert.equal(/from "three|from "\.\/(screens|scene)\.js"/.test(readFileSync(resolve(webRoot, "src", file), "utf8")), false, `${file} loads the 3D code up front`);
    }
  });
  it("buttons, nav links, chips, tabs, questions and footer links meet the 44 point tap target", () => {
    assert.equal(vars.get("--min-tap-target"), "44px");
    for (const re of [/\.button\s*\{[^}]*min-height: var\(--min-tap-target\)/, /\.top nav a:not\(\.button\)\s*\{[^}]*min-height: var\(--min-tap-target\)/, /\.wordmark\s*\{[^}]*min-height: var\(--min-tap-target\)/, /\.foot-links a\s*\{[^}]*min-height: var\(--min-tap-target\)/]) assert.match(css, re);
    for (const re of [/\.lp \.btn\{[^}]*min-height:46px/, /\.lp nav \.btn\{[^}]*min-height:44px/, /\.lp nav \.links a\{[^}]*min-height:44px/, /\.lp \.chip\{[^}]*min-height:44px/, /\.lp \.ctrl \.chip\{min-height:44px/, /\.lp \.tab\{[^}]*min-height:46px/, /\.lp summary\{[^}]*min-height:56px/, /\.lp footer a\{[^}]*min-height:44px/]) assert.match(lpCss, re);
  });
  it("respects Reduce Motion and keeps a visible focus ring", () => {
    assert.match(css, /prefers-reduced-motion: reduce\)[\s\S]*?animation: none !important/);
    assert.match(css, /:focus-visible\s*\{\s*outline: 3px solid/);
    assert.match(lpCss, /prefers-reduced-motion:reduce\)\{[^}]*animation:none!important/);
    assert.match(lpCss, /\.lp :focus-visible\{outline:2px solid/);
  });

  // the landing page's own palette, read from the stylesheet
  const palette = new Map([...(/\.lp\{([^}]*)\}/.exec(lpCss)![1]!).matchAll(/(--[a-z]+):(#[0-9A-Fa-f]{3,6})\b/g)].map((m) => [m[1]!, parseColor(m[2]!.length === 4 ? `#${m[2]!.slice(1).replace(/./g, "$&$&")}` : m[2]!)]));
  const p = (name: string): ReturnType<typeof parseColor> => palette.get(name)!;
  const pairs: Array<[string, ReturnType<typeof parseColor>, ReturnType<typeof parseColor>, number]> = [
    ["text on the page", p("--ink"), p("--bg"), 7],
    ["secondary text on the page", p("--soft"), p("--bg"), 7],
    ["muted text on the page", p("--mute"), p("--bg"), 4.5],
    ["gold on the page", p("--gold"), p("--bg"), 7],
    ["secondary text on a card", p("--soft"), p("--card"), 7],
    ["muted text on a card", p("--mute"), p("--card"), 4.5],
    ["gold on a card", p("--gold"), p("--card"), 4.5],
    ["secondary text on the honest note", p("--soft"), p("--goldfill"), 4.5],
    ["gold on the honest note", p("--gold"), p("--goldfill"), 4.5],
    ["button text on the primary button", parseColor("#000000"), p("--ink"), 7],
    ["text on the ghost button", p("--ink"), p("--fill"), 7],
    ["text on a chip or platform pill", p("--soft"), parseColor("#0E0E10"), 7],
    ["text on the chosen chip or step number", parseColor("#000000"), p("--ink"), 7],
    ["text on the chosen tab", parseColor("#000000"), p("--ink"), 7],
    ["secondary text on the tab bar", p("--soft"), p("--fill"), 4.5],
    ["black tick on a gold cell", parseColor("#000000"), p("--gold"), 7],
  ];
  for (const [name, fg, back, min] of pairs) it(`contrast: ${name} is at least ${min}:1`, () => assert.ok(contrast(fg, back) >= min, `${contrast(fg, back).toFixed(2)}:1`));
  it("a dashed gold outline is visible on the page (3:1 for a graphic)", () => assert.ok(contrast(over([201, 165, 74, 0.55], p("--bg")), p("--bg")) >= 3));
});

describe("the 3D layer's contract with the page", () => {
  const sceneSource = readFileSync(resolve(webRoot, "src/landing/scene.js"), "utf8");
  const islandSource = readFileSync(resolve(webRoot, "src/landing/LandingScene.tsx"), "utf8");
  it("the page has every element the scene and the screens look up", () => {
    for (const id of ["gl", "macstage", "everywhere", "lp-nav", "m-open", "m-hiy", "m-exp", "m-col"]) {
      assert.match(landing, new RegExp(`id="${id}"`), id);
      assert.ok(sceneSource.includes(id) || islandSource.includes(id) || id.startsWith("m-"), `${id} is no longer looked up`);
    }
    for (const cls of ["pin", "head", "ctrl", "stage", "macstage"]) assert.match(landing, new RegExp(`class="[^"]*\\b${cls}\\b`), cls);
    assert.equal((landing.match(/data-ry="/g) ?? []).length, 2, "the two phone stages say which way the phone turns");
  });
  it("the Mac section is the tall scroll track with a sticky pin inside it", () => {
    assert.match(lpCss, /\.lp \.every\{[^}]*height:460vh/);
    assert.match(lpCss, /\.lp \.pin\{[^}]*position:sticky[^}]*z-index:3/);
    assert.match(lpCss, /\.lp #gl\{[^}]*position:fixed[^}]*pointer-events:none[^}]*z-index:2/);
  });
  it("the two models are served from /models and are compressed glTF files the scene can find its screens in", () => {
    const names = (file: string): { materials: string[]; nodes: string[] } => {
      const glb = readFileSync(resolve(webRoot, "public/models", file));
      assert.equal(glb.subarray(0, 4).toString(), "glTF");
      assert.ok(glb.length < 2_000_000, `${file} is ${glb.length} bytes`);
      const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as { materials: Array<{ name: string }>; nodes: Array<{ name?: string }>; extensionsUsed: string[] };
      assert.ok(json.extensionsUsed.includes("EXT_meshopt_compression"), "the scene's loader expects meshopt");
      return { materials: json.materials.map((m) => m.name), nodes: json.nodes.map((n) => n.name ?? "") };
    };
    assert.ok(names("phone.glb").materials.includes("4130c6244c49c5d5712e"), "the phone's screen material");
    const mac = names("mac.glb");
    assert.ok(mac.materials.includes("HlQwFCAPWzetDQy"), "the laptop's screen material");
    assert.ok(mac.nodes.some((n) => /RcexTyyhpuJYATQ/.test(n)), "the laptop's lid");
    assert.match(islandSource, /\/models\/phone\.glb/);
    assert.match(islandSource, /\/models\/mac\.glb/);
  });
  it("credits the two models' authors where the licence asks", () => {
    assert.ok(visibleText(landing).includes(copy["web.landing.footer.credits"]!));
    assert.match(copy["web.landing.footer.credits"]!, /Wes/);
    assert.match(copy["web.landing.footer.credits"]!, /Apple User/);
  });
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
  it("the policy source file never allows inline or eval script (only WebAssembly, for the 3D models), and the deploy adds hashes for Next's own inline scripts", () => {
    const csp = header("/(.*)", "Content-Security-Policy")!;
    assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
    assert.equal(/script-src[^;]*(unsafe-inline|[^-]unsafe-eval)/.test(csp), false);
    assert.match(csp, /img-src 'self' data: blob:;/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /connect-src 'self' blob: https:\/\/relay-production-46f25af5\.up\.railway\.app(;|$)/);
  });
  it("lets this origin use passkeys and the microphone, and nothing else asked of the browser", () => {
    const p = header("/(.*)", "Permissions-Policy")!;
    for (const re of [/publickey-credentials-get=\(self\)/, /publickey-credentials-create=\(self\)/, /microphone=\(self\)/, /camera=\(\)/]) assert.match(p, re);
  });
  it("serves the 3D models as glTF and lets a browser keep them for a day", () => {
    assert.equal(header("/models/(.*)", "Content-Type"), "model/gltf-binary");
    assert.equal(header("/models/(.*)", "Cache-Control"), "public, max-age=86400");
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
