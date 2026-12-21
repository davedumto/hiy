// The word checks behind D-049 to D-054 and D-058. Plain Node, no packages.
//
//   copy lint      banned words in primary UI copy (D-053) and "hiyed", on the Mac screens and the web screens (D-112)
//   glossary lint  retired product words in identifiers, paths, events, database names and screen text (D-050)
//   key lint       copy keys are feature.screen.element, every key is used or pending, no unknown key is used (D-052)
//   sync check     the copy bundled in the Swift package equals shared/copy/en.json byte for byte (D-051)
//   spray lint     the reserved word stays out of everything but the files that record the decision (D-054)
//
// Every function takes the repository root, so the same checks run on any checkout (the report's "first run" numbers
// come from running them on the commit before the renames).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const COPY_JSON = "shared/copy/en.json";
export const PENDING_JSON = "shared/copy/pending.json";
export const BUNDLED_COPY = "ios/Packages/HiyKit/Sources/HiyCore/Resources/copy-en.json";

/** Keys under these prefixes may use the chain words, because the screens they belong to may (D-053). */
export const CHAIN_WORD_KEY_PREFIXES = ["receive.outside.", "settings.about.", "details.", "debug.", "web.landing.footer."];

/** Shared keys have two parts; every other key is feature.screen.element or longer. */
export const SHARED_KEY_FEATURES = ["common", "error"];

/** Words banned in primary UI copy (D-053). `drop` is checked with the same list. */
const BANNED_UI = [
  ["channel", /\bchannels?\b/i],
  ["table", /\btables?\b/i],
  ["transfer", /\btransfers?\b|\btransferr?(ed|ing)\b/i],
  ["recipient", /\brecipients?\b/i],
  ["wallet address", /\bwallet address(es)?\b/i],
  ["blockchain", /\bblockchains?\b/i],
  ["Stellar", /\bstellar\b/i],
  ["USDC", /\busdc\b/i],
  ["smart account", /\bsmart accounts?\b/i],
  ["transaction", /\btransactions?\b/i],
  ["hiyed", /\bhiyed\b/i],
  ["hive", /\bhives?\b/i],
  ["drop", /\bdrops?\b/i],
  // W19: the person never sees a wallet address, or which network this is.
  ["address", /\baddress(es)?\b/i],
  ["testnet", /\btest ?net\b/i],
  ["mainnet", /\bmain ?net\b/i],
  // P2: money asked for is an "ask", never a "request".
  ["request", /\brequest(s|ed|ing)?\b/i],
];

/** The banned words found in one piece of screen text. */
export function bannedWordsIn(text) {
  return BANNED_UI.filter(([, re]) => re.test(text)).map(([name]) => name);
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading the repository

export function trackedFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((f) => f && existsSync(join(root, f)));
}

function readText(root, file) {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return null;
  }
}

const BINARY = /\.(wasm|png|jpe?g|gif|pdf|ico|icns|car|ttf|otf|woff2?)$/i;

// ---------------------------------------------------------------------------------------------------------------------
// Copy lint

const SCREEN_SWIFT = [
  /^ios\/Packages\/HiyKit\/Sources\/HiyMacUI\/(Views|AppKit)\//,
  /^ios\/Packages\/HiyKit\/Sources\/HiyOnboardingUI\//,
];

/** Web screens: component and screen folders of the web app, and its HTML entry pages. Chain code in shared/core is not screen text. */
const SCREEN_WEB_CODE = /^web\/passkey-domain\/src\/(screens|components|landing)\/.*\.(ts|tsx)$/;
const SCREEN_WEB_HTML = /^web\/passkey-domain\/(index|app\/index|invite\/index)\.html$/;
/** Code that reads copy keys: the Swift app, the web app and the shared web core. */
const COPY_KEY_USERS = [/^ios\/Packages\/HiyKit\/Sources\/.*\.swift$/, /^web\/passkey-domain\/src\/.*\.(ts|tsx)$/, /^shared\/core\/src\/.*\.ts$/];
const isKeyUser = (file) => COPY_KEY_USERS.some((re) => re.test(file));

/** The copy keys a web page names with `{{copy:key}}` tokens; the build fills them from en.json. */
export function htmlCopyKeys(html) {
  return [...html.matchAll(/\{\{copy:([^}\s]+)\}\}/g)].map((m) => m[1]);
}

/** The string literals on one line of TypeScript: "...", '...' and `...` (interpolations removed), comments skipped. */
export function tsLiterals(line) {
  const out = [];
  for (const m of withoutComment(line).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
    out.push((m[1] ?? m[2] ?? m[3] ?? "").replace(/\$\{[^}]*\}/g, " "));
  }
  return out;
}

/** A lowercase token with no spaces is a class name, id, path or key, not a sentence. */
const looksLikeIdentifier = (text) => /^[a-z][\w./:#@-]*$/.test(text);

/** The visible text of an HTML page: text between tags, and alt, title, aria-label, placeholder and content attributes. */
export function htmlTexts(html) {
  const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  const out = [];
  for (const m of body.matchAll(/>([^<>]+)</g)) if (m[1].trim()) out.push(m[1].trim());
  for (const m of body.matchAll(/\b(?:alt|title|aria-label|placeholder|content)="([^"]*)"/gi)) if (m[1].trim()) out.push(m[1].trim());
  return out;
}

/** The text of the string literals on one Swift line, with interpolations removed and comments skipped. */
export function swiftLiterals(line) {
  const code = line.replace(/\/\/.*$/, "");
  const out = [];
  for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) out.push(m[1].replace(/\\\([^)]*\)/g, " "));
  return out;
}

export function copyLint(root) {
  const hits = [];
  const copy = JSON.parse(readText(root, COPY_JSON) ?? "{}");
  for (const [key, value] of Object.entries(copy)) {
    const allowed = CHAIN_WORD_KEY_PREFIXES.some((p) => key.startsWith(p));
    for (const word of bannedWordsIn(value)) {
      if (allowed && word !== "hiyed" && word !== "hive") continue;
      hits.push({ rule: "copy", file: COPY_JSON, line: 0, text: `${key}: "${value}" uses "${word}"` });
    }
  }
  const keys = new Set(Object.keys(copy));
  const check = (file, line, text) => {
    // A {{copy:key}} token is the key's text, which the en.json check above already covers.
    if (keys.has(text) || looksLikeIdentifier(text) || /^(\{\{copy:[^}\s]+\}\}\s*)+$/.test(text)) return;
    for (const word of bannedWordsIn(text)) hits.push({ rule: "copy", file, line, text: `"${text}" uses "${word}"` });
  };
  for (const file of trackedFiles(root)) {
    if (SCREEN_SWIFT.some((re) => re.test(file))) {
      (readText(root, file) ?? "").split("\n").forEach((line, i) => {
        for (const text of swiftLiterals(line)) {
          if (keys.has(text)) continue;
          for (const word of bannedWordsIn(text)) hits.push({ rule: "copy", file, line: i + 1, text: `"${text}" uses "${word}"` });
        }
      });
    } else if (SCREEN_WEB_CODE.test(file)) {
      (readText(root, file) ?? "").split("\n").forEach((line, i) => {
        for (const text of tsLiterals(line)) check(file, i + 1, text);
        // JSX text between tags on one line: <p>Send a transfer</p>
        if (/\.tsx$/.test(file)) for (const m of withoutComment(line).matchAll(/>([^<>{}]+)</g)) if (m[1].trim()) check(file, i + 1, m[1].trim());
      });
    } else if (SCREEN_WEB_HTML.test(file)) {
      for (const text of htmlTexts(readText(root, file) ?? "")) check(file, 0, text);
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------------------------------
// Glossary lint

/** The retired words, as whole words of an identifier (camelCase and snake_case are split). */
export const RETIRED_WORDS = new Set([
  "drop", "drops", "split", "splits", "channel", "channels", "participant", "participants",
  "contact", "contacts", "peer", "peers", "hive", "hiyed",
  // W3 (D-061): "payment" is the chain layer's word; the app says hiy.
  "payment", "payments",
]);
/** Words that are retired in the app but belong to the chain layer, so these files may use them. */
const CHAIN_LAYER_WORDS = new Set(["payment", "payments"]);
const CHAIN_LAYER_FILES = [
  /^ios\/Packages\/HiyKit\/Sources\/(HiyStellar|HiyCore\/StrKey)/,
  /^ios\/Packages\/HiyKit\/Tests\/HiyStellarTests\//,
  /^contracts\//,
  /^relay\/src\/(stellar|server\/chain)\.ts$/,
  /^relay\/scripts\//,
  /^relay\/src\/server\/ramp\//, // the partners' own words on the wire (Linq's status "awaiting payment")
  /^docs\//,
];
const RETIRED_WHOLE_TOKENS = new Set(["perpersonamount"]);

/** Tokens that look retired but belong to Swift, SQL or the language, so they are not the product word. */
const NOT_THE_PRODUCT_WORD = new Set(["dropFirst", "dropLast", "dropWhile", "SplitMix64", "splitRs", "DROP", "TABLE", "contactSupport"]);

export function identifierWords(token) {
  return token
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

/** A line of code without its trailing `//` comment, or "" when it is a comment line (`//`, `/*`, ` *`). */
export function withoutComment(line) {
  if (/^\s*(\/\/|\/\*|\*)/.test(line)) return "";
  let quotes = 0;
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] === "\\") { i++; continue; }
    if (line[i] === '"') quotes++;
    if (line[i] === "/" && line[i + 1] === "/" && quotes % 2 === 0 && line[i - 1] !== ":") return line.slice(0, i);
  }
  return line;
}

/** The retired words on one line of code or screen text: [{ token, word }]. */
export function retiredWordsIn(line) {
  const hits = [];
  for (const m of line.matchAll(/[A-Za-z0-9_]+/g)) {
    const token = m[0];
    if (NOT_THE_PRODUCT_WORD.has(token)) continue;
    const before = line[m.index - 1];
    const after = line[m.index + token.length];
    // `collection.drop { }` and `string.split(separator:)` are the standard library.
    if (before === "." && (token === "drop" || token === "split")) continue;
    // "Contact support" is a verb phrase.
    if (token.toLowerCase() === "contact" && /^\s+support/i.test(line.slice(m.index + token.length))) continue;
    // A SQL keyword is upper case on its own: DROP TABLE.
    if (/^(DROP|TABLE)$/.test(token)) continue;
    if (RETIRED_WHOLE_TOKENS.has(token.toLowerCase())) {
      hits.push({ token, word: token });
      continue;
    }
    const word = identifierWords(token).find((w) => RETIRED_WORDS.has(w));
    if (word) hits.push({ token, word });
    void after;
  }
  return hits;
}

const CODE_FILE = /\.(swift|ts|mjs|js|rs|json|sql|sh|yml|yaml|html|toml)$/;

/** Code that is allowed to name the retired words, on purpose: old databases, old words in lint tests, old run records. */
const GLOSSARY_LINT_SKIP_FILES = [
  /^shared\/copy\/lint/,
  /Resources\/colors\.json$/, // a copy of the design canvas's token file, whose names are not ours to change
  /package-lock\.json$/,
  /Cargo\.lock$/,
  /^docs\/relay-v1-testnet-run\.json$/,
  /^Hiy-design-assets\//,
  /^ios\/Packages\/HiyKit\/Tests\/HiyCoreTests\/CopyTests\.swift$/,
];

/** Lines between these markers describe a database an older relay wrote, so they keep the old names. */
const LEGACY_BEGIN = "legacy-names:begin";
const LEGACY_END = "legacy-names:end";
/** One line that must name an old table or word to reach an old database. */
const LEGACY_LINE = "legacy-names:line";

export function glossaryLint(root) {
  const hits = [];
  for (const file of trackedFiles(root)) {
    if (BINARY.test(file) || GLOSSARY_LINT_SKIP_FILES.some((re) => re.test(file))) continue;
    // The path is a name too.
    for (const { token, word } of retiredWordsIn(file.replace(/[/.]/g, " "))) {
      hits.push({ rule: "glossary", file, line: 0, text: `path has "${token}" (${word})` });
    }
    if (!CODE_FILE.test(file)) continue;
    const text = readText(root, file);
    if (text === null) continue;
    let legacy = false;
    text.split("\n").forEach((line, i) => {
      if (line.includes(LEGACY_BEGIN)) legacy = true;
      if (!legacy && !line.includes(LEGACY_LINE)) {
        const chainLayer = CHAIN_LAYER_FILES.some((re) => re.test(file));
        for (const { token, word } of retiredWordsIn(withoutComment(line))) if (!(chainLayer && CHAIN_LAYER_WORDS.has(word))) hits.push({ rule: "glossary", file, line: i + 1, text: `"${token}" (${word}): ${line.trim().slice(0, 100)}` });
      }
      if (line.includes(LEGACY_END)) legacy = false;
    });
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------------------------------
// Key lint

/** A copy key is shaped feature.screen.element, or common.x / error.x for the shared ones. */
export function keyShapeProblem(key) {
  if (!/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(key)) return "is not dotted words";
  const parts = key.split(".");
  if (SHARED_KEY_FEATURES.includes(parts[0])) return null;
  if (parts.length < 3) return "is not feature.screen.element";
  return null;
}

export function keyLint(root) {
  const hits = [];
  const copy = JSON.parse(readText(root, COPY_JSON) ?? "{}");
  const pending = JSON.parse(readText(root, PENDING_JSON) ?? "[]");
  const keys = Object.keys(copy);
  const features = new Set(keys.map((k) => k.split(".")[0]));
  for (const key of keys) {
    const problem = keyShapeProblem(key);
    if (problem) hits.push({ rule: "key", file: COPY_JSON, line: 0, text: `${key} ${problem}` });
  }
  for (const key of pending) {
    if (!(key in copy)) hits.push({ rule: "key", file: PENDING_JSON, line: 0, text: `pending key ${key} is not in en.json` });
  }
  // Every key-shaped literal in app code must be a real key; every key must be used, or be pending and unused.
  const used = new Map();
  for (const file of trackedFiles(root)) {
    if (!isKeyUser(file)) continue;
    const literals = file.endsWith(".swift") ? swiftLiterals : tsLiterals;
    (readText(root, file) ?? "").split("\n").forEach((line, i) => {
      if (/^\s*\/\//.test(line)) return;
      for (const text of literals(line)) {
        if (!/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(text) || !features.has(text.split(".")[0])) continue;
        if (!(text in copy)) hits.push({ rule: "key", file, line: i + 1, text: `"${text}" is not in en.json` });
        else used.set(text, `${file}:${i + 1}`);
      }
    });
  }
  for (const file of trackedFiles(root)) {
    if (!SCREEN_WEB_HTML.test(file) && !/^web\/passkey-domain\/.*\.html$/.test(file)) continue;
    (readText(root, file) ?? "").split("\n").forEach((line, i) => {
      for (const text of htmlCopyKeys(line)) {
        if (!(text in copy)) hits.push({ rule: "key", file, line: i + 1, text: `"${text}" is not in en.json` });
        else used.set(text, `${file}:${i + 1}`);
      }
    });
  }
  const pendingSet = new Set(pending);
  for (const key of keys) {
    if (pendingSet.has(key) && used.has(key)) hits.push({ rule: "key", file: used.get(key).split(":")[0], line: Number(used.get(key).split(":")[1]), text: `${key} is pending but used` });
    if (!pendingSet.has(key) && !used.has(key)) hits.push({ rule: "key", file: COPY_JSON, line: 0, text: `${key} is not used and not pending` });
  }
  return hits;
}

// ---------------------------------------------------------------------------------------------------------------------
// Sync check

export function syncCheck(root) {
  const a = readText(root, COPY_JSON);
  const b = readText(root, BUNDLED_COPY);
  if (a === null || b === null) return [{ rule: "sync", file: a === null ? COPY_JSON : BUNDLED_COPY, line: 0, text: "missing" }];
  if (a === b) return [];
  const A = JSON.parse(a);
  const B = JSON.parse(b);
  const diff = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => A[k] !== B[k]);
  return [{ rule: "sync", file: BUNDLED_COPY, line: 0, text: `differs from ${COPY_JSON}${diff.length ? `: ${diff.slice(0, 5).join(", ")}` : " (bytes only)"}` }];
}

// ---------------------------------------------------------------------------------------------------------------------
// Spray lint

/** The files that may say the reserved word: the glossary, the decision that reserves it, the record of the discovery, and the checks. */
const SPRAY_ALLOWED = [
  /^docs\/GLOSSARY\.md$/,
  /^docs\/DECISIONS\.md$/,
  /^docs\/copy\/discovery\.md$/,
  /^shared\/copy\/lint/,
  /^ios\/Packages\/HiyKit\/Tests\/HiyCoreTests\/CopyTests\.swift$/,
];

export function sprayLint(root) {
  const hits = [];
  for (const file of trackedFiles(root)) {
    if (BINARY.test(file) || SPRAY_ALLOWED.some((re) => re.test(file))) continue;
    if (/spray/i.test(file)) hits.push({ rule: "spray", file, line: 0, text: "path" });
    const text = readText(root, file);
    if (text === null) continue;
    text.split("\n").forEach((line, i) => {
      if (/spray/i.test(line)) hits.push({ rule: "spray", file, line: i + 1, text: line.trim().slice(0, 100) });
    });
  }
  return hits;
}

export const ALL_LINTS = { copy: copyLint, glossary: glossaryLint, key: keyLint, sync: syncCheck, spray: sprayLint };
