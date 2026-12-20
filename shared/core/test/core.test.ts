import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  concat, equalBytes, fromBase64, fromBase64Url, fromHex, makeCopy, placeholdersOf, toBase64, toBase64Url, toHex, cssRoot, cssVariables, kebab, brandCssRoot, brandVariables, type BrandTokens, type DesignTokens,
} from "../src/index.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

describe("the web build has no Node built-ins", () => {
  const dir = fileURLToPath(new URL("../src/", import.meta.url));
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    it(`${file} uses no node: import, Buffer, process or require`, () => {
      const code = readFileSync(dir + file, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join("\n");
      assert.doesNotMatch(code, /from\s+["']node:/);
      assert.doesNotMatch(code, /\bBuffer\b/);
      assert.doesNotMatch(code, /\bprocess\./);
      assert.doesNotMatch(code, /\brequire\(/);
    });
  }
  it("depends on nothing but the Stellar base entry point and noble hashes", () => {
    const pkg = JSON.parse(readFileSync(dir + "../package.json", "utf8")) as { dependencies: Record<string, string> };
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@noble/hashes", "@stellar/stellar-sdk"]);
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      for (const m of readFileSync(dir + file, "utf8").matchAll(/from\s+"(@stellar\/[^"]+)"/g)) assert.equal(m[1], "@stellar/stellar-sdk/base", `${file} imports the whole SDK, which pulls in the network client`);
    }
  });
});

describe("byte helpers", () => {
  it("hex round trips and refuses bad input", () => {
    assert.equal(toHex(fromHex("00ff10")), "00ff10");
    assert.equal(toHex(new Uint8Array()), "");
    for (const bad of ["abc", "zz", "0x00", " 00"]) assert.throws(() => fromHex(bad), SyntaxError);
  });
  it("base64 and base64url round trip for every length 0..40, including bytes that use + and /", () => {
    for (let n = 0; n <= 40; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 251) & 0xff);
      assert.equal(toHex(fromBase64(toBase64(b))), toHex(b));
      assert.equal(toHex(fromBase64Url(toBase64Url(b))), toHex(b));
      assert.doesNotMatch(toBase64Url(b), /[+/=]/);
    }
    assert.equal(toBase64Url(Uint8Array.of(0xfb, 0xff)), "-_8");
    assert.throws(() => fromBase64Url("a+b"), SyntaxError);
  });
  it("concat and equalBytes", () => {
    assert.equal(toHex(concat(Uint8Array.of(1), new Uint8Array(), Uint8Array.of(2, 3))), "010203");
    assert.equal(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 2)), true);
    assert.equal(equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 3)), false);
    assert.equal(equalBytes(Uint8Array.of(1), Uint8Array.of(1, 2)), false);
  });
});

describe("copy", () => {
  const en = JSON.parse(readFileSync(root + "shared/copy/en.json", "utf8")) as Record<string, string>;
  const t = makeCopy({ "a.b.c": "Hiy {name} {amount}.", "a.b.d": "Plain" });
  it("fills placeholders", () => assert.equal(t("a.b.c", { name: "Tobi", amount: "$20" }), "Hiy Tobi $20."));
  it("accepts numbers", () => assert.equal(t("a.b.c", { name: "Tobi", amount: 20 }), "Hiy Tobi 20."));
  it("throws on an unknown key", () => assert.throws(() => t("a.b.zzz"), /unknown copy key/));
  it("throws on a missing placeholder value", () => assert.throws(() => t("a.b.c", { name: "Tobi" }), /needs a value for \{amount\}/));
  it("leaves text with no placeholder alone", () => assert.equal(t("a.b.d"), "Plain"));
  it("lists placeholders in order", () => assert.deepEqual(placeholdersOf("{b} then {a} then {b}"), ["b", "a", "b"]));
  it("every key in the shared copy file can be rendered when all its placeholders are given", () => {
    const render = makeCopy(en);
    for (const [key, template] of Object.entries(en)) {
      const values = Object.fromEntries(placeholdersOf(template).map((p) => [p, "x"]));
      assert.doesNotThrow(() => render(key, values), key);
    }
  });
  it("the footer line the brief asks for is in the shared file", () => {
    assert.equal(en["web.join.footer"], "Hiy. Living the Hiylife.");
  });
});

describe("design tokens", () => {
  const tokens = JSON.parse(readFileSync(root + "ios/Packages/HiyKit/Sources/HiyMacUI/Resources/colors.json", "utf8")) as DesignTokens;
  const vars = new Map(cssVariables(tokens));
  it("names are kebab-case", () => {
    assert.equal(kebab("primaryButtonBg"), "primary-button-bg");
    assert.equal(kebab("Me / Kemi"), "me-kemi");
    assert.equal(kebab("appleSystemBlue (system sheets only)"), "apple-system-blue");
  });
  it("carries the Mac app's colours byte for byte", () => {
    assert.equal(vars.get("--text-primary"), "#F2F2F7");
    assert.equal(vars.get("--action-primary-button-bg"), "#F2F2F7");
    assert.equal(vars.get("--action-error"), "#E5484D");
    assert.equal(vars.get("--surface-fill1"), "rgba(255,255,255,0.06)");
    assert.equal(vars.get("--surface-iphone-background"), "#1C1C1E");
    assert.equal(vars.get("--min-tap-target"), "44px");
    assert.equal(vars.get("--type-size-body"), "15px");
    assert.equal(vars.get("--radius-button"), "26px");
  });
  it("leaves out the avatar ring, which is not a plain colour, and the popover gradient is kept", () => {
    assert.equal([...vars.keys()].some((k) => k.startsWith("--avatar-add")), false);
    assert.match(vars.get("--surface-menu-bar-popover")!, /^linear-gradient/);
  });
  it("every value is a colour, a pixel size or a weight", () => {
    for (const [k, v] of vars) assert.match(v, /^(#[0-9a-f]{3,8}|rgba?\(.*\)|linear-gradient\(.*\)|\d+(\.\d+)?px|\d+)$/i, k);
  });
  it("renders a :root block with one line per variable", () => {
    const css = cssRoot(tokens);
    assert.match(css, /^:root \{\n/);
    assert.equal(css.split("\n").filter((l) => l.startsWith("  --")).length, vars.size);
  });
});

describe("tags and hiyve ids", () => {
  it("normalise the way the relay does, for every shape of input", async () => {
    const { normalizeTag: relayNormalize } = await import("../../../relay/src/server/tags.ts");
    const { normalizeTag, HIYVE_ID_PATTERN } = await import("../src/index.ts");
    const inputs = ["@Kemi_01", "kemi_01", " @tobi ", "ab", "abc", "a".repeat(20), "a".repeat(21), "@", "", "ke mi", "kemi!", "KÉMI", "@@kemi", "٣٣٣", "a-b-c", "@ABC"];
    for (const input of inputs) {
      let expected: string | null;
      try {
        expected = relayNormalize(input.trim());
      } catch {
        expected = null;
      }
      assert.equal(normalizeTag(input), expected, JSON.stringify(input));
    }
    assert.match("0123456789abcdef", HIYVE_ID_PATTERN);
    for (const bad of ["0123456789ABCDEF", "0123456789abcde", "0123456789abcdefa", "xyz"]) assert.doesNotMatch(bad, HIYVE_ID_PATTERN);
  });
});

describe("brand tokens (D-116)", () => {
  const brand = JSON.parse(readFileSync(root + "shared/tokens/brand.json", "utf8")) as BrandTokens;
  const vars = new Map(brandVariables(brand));
  const landing = readFileSync(root + "web/passkey-domain/src/landing/landing.css", "utf8");
  it("names are kebab-case under --brand-", () => {
    assert.equal(vars.get("--brand-bg"), "#000000");
    assert.equal(vars.get("--brand-gold-fill"), "#2E2714");
    assert.equal(vars.get("--brand-radius-card"), "24px");
    assert.equal(vars.get("--brand-popover-width"), "420px");
    assert.match(vars.get("--brand-font-sans")!, /SF Pro/);
  });
  it("the landing page's own palette is the same palette, so the two cannot drift", () => {
    const own = (name: string): string => new RegExp(`--${name}:(#[0-9A-Fa-f]{3,6})`).exec(landing)![1]!.toUpperCase();
    const norm = (hex: string): string => (hex.length === 4 ? "#" + [...hex.slice(1)].map((c) => c + c).join("") : hex).toUpperCase();
    for (const [landingName, brandName] of [["bg", "bg"], ["ink", "ink"], ["mute", "mute"], ["soft", "soft"], ["line", "line"], ["card", "card"], ["fill", "fill"], ["gold", "gold"], ["goldfill", "goldFill"]] as const) {
      assert.equal(norm(own(landingName)), norm(brand.color[brandName]!), landingName);
    }
  });
  it("emits one :root block", () => {
    const css = brandCssRoot(brand);
    assert.ok(css.startsWith(":root {\n  --brand-bg: #000000;"));
    assert.equal(css.match(/:root/g)!.length, 1);
  });
});
