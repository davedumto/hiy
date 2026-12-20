// Runs the word checks (lint-lib.mjs) on this repository, and proves each rule on small cases and on a throwaway repository
// that breaks every rule. Run: cd relay && npm run test:copy
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALL_LINTS, bannedWordsIn, copyLint, glossaryLint, identifierWords, keyLint, keyShapeProblem, retiredWordsIn, sprayLint, swiftLiterals,
  syncCheck, withoutComment, tsLiterals, htmlTexts, htmlCopyKeys,
} from "./lint-lib.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const show = (hits) => hits.slice(0, 20).map((h) => `${h.file}:${h.line} ${h.text}`).join("\n");

describe("this repository", () => {
  for (const [name, run] of Object.entries(ALL_LINTS)) {
    it(`${name} lint finds nothing`, () => {
      const hits = run(repo);
      assert.equal(hits.length, 0, `${hits.length} hits:\n${show(hits)}`);
    });
  }
});

describe("banned words in screen text (D-053)", () => {
  const banned = {
    channel: "Open the channel", table: "Pull up a table", transfer: "Transfer sent", recipient: "Pick a recipient",
    "wallet address": "Paste a wallet address", blockchain: "Built on a blockchain", Stellar: "Powered by Stellar", USDC: "Send USDC",
    "smart account": "Your smart account", transaction: "Transaction failed", hiyed: "You hiyed Ama", hive: "Join the hive", drop: "Your drop",
  };
  for (const [word, text] of Object.entries(banned)) {
    it(`catches "${word}"`, () => assert.ok(bannedWordsIn(text).includes(word), text));
  }
  it("catches plurals and capitals", () => {
    assert.ok(bannedWordsIn("CHANNELS").includes("channel"));
    assert.ok(bannedWordsIn("two transactions").includes("transaction"));
    assert.ok(bannedWordsIn("Drops").includes("drop"));
  });
  it("lets the product words through", () => {
    for (const text of ["Hiy Ama $5", "You hiy'd Ama $5", "Start a hiyve", "Welcome to the Hiylife, Ama.", "The hiyve is settled", "Touch ID", "Your Hiy is ready", "Sweet. Everyone's in.", "Droplet", "tablet"]) {
      assert.deepEqual(bannedWordsIn(text), [], text);
    }
  });
  it("does not mistake hiyve for hive, or a longer word for a banned one", () => {
    assert.deepEqual(bannedWordsIn("hiyve hiyves"), []);
    assert.deepEqual(bannedWordsIn("stable and tablet and dropdown and transferable"), []);
    assert.deepEqual(bannedWordsIn("wallet addresses"), ["wallet address", "address"]);
  });
});

describe("Swift string literals", () => {
  it("reads literals, drops interpolations and comments", () => {
    assert.deepEqual(swiftLiterals('Text("Hello \\(name)!") // "ignored"'), ["Hello  !"]);
    assert.deepEqual(swiftLiterals('let a = "x", b = "y"'), ["x", "y"]);
    assert.deepEqual(swiftLiterals("// only a comment"), []);
    assert.deepEqual(swiftLiterals('Text("say \\"hi\\"")'), ['say \\"hi\\"']);
  });
});

describe("retired words in code (D-050)", () => {
  const caught = ["dropId", "drop_id", "DropState", "create_drop", "drops", "ChannelView", "selectedChannelID", "SplitShare", "split_bill", "participants",
    "perPersonAmount", "contact_list", "peerBefore", "hive", "hiyed", "AttestedDropRequest"];
  for (const token of caught) it(`catches ${token}`, () => assert.ok(retiredWordsIn(`let x = ${token}`).length > 0, token));

  const fine = ["claimId", "ClaimState", "hiyve", "HiyveShare", "Conversation", "face", "dropFirst", "dropLast", "dropWhile", "SplitMix64", "splitRs",
    "dropdown", "dropped", "stable", "printable", "variable", "contactSupport", "members", "table"];
  for (const token of fine) it(`lets ${token} through`, () => assert.deepEqual(retiredWordsIn(`let x = ${token}`), [], token));

  it("lets the standard library through", () => {
    assert.deepEqual(retiredWordsIn("Array(content.drop { $0 == 0 })"), []);
    assert.deepEqual(retiredWordsIn('text.split(separator: " ")'), []);
    assert.deepEqual(retiredWordsIn("DROP TABLE x"), []);
    assert.deepEqual(retiredWordsIn("Contact support if this stays."), []);
  });
  it("still catches a bare drop that is not a method call", () => {
    assert.equal(retiredWordsIn("let drop = 1").length, 1);
    assert.equal(retiredWordsIn("a split view").length, 1);
  });
  it("splits identifiers into words", () => {
    assert.deepEqual(identifierWords("dropId"), ["drop", "id"]);
    assert.deepEqual(identifierWords("create_drop"), ["create", "drop"]);
    assert.deepEqual(identifierWords("HTTPSplitShare"), ["http", "split", "share"]);
    assert.deepEqual(identifierWords("perPersonAmount"), ["per", "person", "amount"]);
  });
  it("skips comments but not trailing code", () => {
    assert.equal(withoutComment("// the drop was claimed"), "");
    assert.equal(withoutComment(" * the channel"), "");
    assert.equal(withoutComment("/** a split */"), "");
    assert.equal(withoutComment("let a = 1 // a drop"), "let a = 1 ");
    assert.equal(withoutComment('let u = "https://x.test/drop"'), 'let u = "https://x.test/drop"');
  });
});

describe("copy keys (D-052)", () => {
  it("accepts feature.screen.element and the shared two-part keys", () => {
    for (const key of ["home.actions.hiy", "onboarding.welcome.title", "hiy.send.review.cta", "common.today", "error.generic", "error.send.failed"]) {
      assert.equal(keyShapeProblem(key), null, key);
    }
  });
  it("refuses a two-part feature key, a stray character and a bare word", () => {
    assert.match(keyShapeProblem("home.hiy"), /feature\.screen\.element/);
    assert.match(keyShapeProblem("Home.screen.x"), /dotted/);
    assert.match(keyShapeProblem("home"), /dotted/);
    assert.match(keyShapeProblem("home..x"), /dotted/);
    assert.match(keyShapeProblem("home.a b.c"), /dotted/);
  });
});

describe("a repository that breaks every rule", () => {
  const dir = mkdtempSync(join(tmpdir(), "hiy-lint-"));
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const MAC = "ios/Packages/HiyKit/Sources/HiyMacUI/Views/Screen.swift";
  write("shared/copy/en.json", JSON.stringify({
    "home.actions.hiy": "Hiy",
    "home.send": "Send",
    "home.list.title": "Your channel list",
    "receive.outside.title": "Receive USDC from outside Hiy",
    "error.generic": "Something went wrong. Try again.",
    "home.list.unused": "Never shown",
    "home.list.later": "Not built yet",
    "home.list.empty": "You hiyed nobody",
  }, null, 2));
  write("shared/copy/pending.json", JSON.stringify(["home.list.later", "home.not.real"]));
  write("ios/Packages/HiyKit/Sources/HiyCore/Resources/copy-en.json", "{}");
  write(MAC, [
    'Text(Copy.text("home.actions.hiy"))',
    'Text(Copy.text("home.actions.typo"))',
    'Text("Send a transfer to a recipient")',
    'Text(Copy.text("home.list.later"))',
    'let x = "Open the channel" // fine in a comment',
    "// Text(\"a comment about a transaction\")",
  ].join("\n"));
  write("ios/Packages/HiyKit/Sources/HiyStellar/DropID.swift", "struct DropID {}\nlet perPersonAmount = 1\nlet ok = dropFirst\n");
  write("relay/src/server/legacy.ts", "// legacy-names:begin\nconst a = 'drops';\n// legacy-names:end\nconst b = 'drops';\nconst c = 'drops'; // legacy-names:line\n");
  write("docs/notes.md", "Say spray here.\n");
  write("docs/GLOSSARY.md", "spray is reserved.\n");
  git("init", "-q");
  git("add", "-A");

  const texts = (hits) => hits.map((h) => `${h.file}:${h.line} ${h.text}`).join("\n");

  it("copy lint finds the banned words in en.json and in screen literals, not in comments or allowed keys", () => {
    const out = texts(copyLint(dir));
    assert.match(out, /home\.list\.title.*channel/);
    assert.match(out, /home\.list\.empty.*hiyed/);
    assert.match(out, new RegExp(`${MAC.replace(/[/.]/g, "\\$&")}:3 .*transfer`));
    assert.match(out, new RegExp(`${MAC.replace(/[/.]/g, "\\$&")}:3 .*recipient`));
    assert.doesNotMatch(out, /receive\.outside/, "chain words are allowed on that screen");
    assert.match(out, new RegExp(`${MAC.replace(/[/.]/g, "\\$&")}:5 .*channel`), "code before a trailing comment is checked");
    assert.doesNotMatch(out, /Screen\.swift:6 /, "a comment line is not screen text");
  });
  it("glossary lint finds retired words in paths and code, honouring the legacy markers", () => {
    const out = texts(glossaryLint(dir));
    assert.match(out, /DropID\.swift.*path has "DropID"/);
    assert.match(out, /DropID\.swift:1 /);
    assert.match(out, /perPersonAmount/);
    assert.doesNotMatch(out, /DropID\.swift:3/, "dropFirst is Swift");
    assert.match(out, /legacy\.ts:4 /);
    assert.doesNotMatch(out, /legacy\.ts:2 /);
    assert.doesNotMatch(out, /legacy\.ts:5 /);
    assert.doesNotMatch(out, /\.md/, "prose documents are not scanned");
  });
  it("key lint finds a bad key, an unknown key, a pending key in use, an unused key and a pending key that does not exist", () => {
    const out = texts(keyLint(dir));
    assert.match(out, /home\.send is not feature\.screen\.element/);
    assert.match(out, /"home\.actions\.typo" is not in en\.json/);
    assert.match(out, /home\.list\.later is pending but used/);
    assert.match(out, /home\.list\.unused is not used and not pending/);
    assert.match(out, /pending key home\.not\.real is not in en\.json/);
    assert.doesNotMatch(out, /home\.actions\.hiy /, "a used key is fine");
    assert.doesNotMatch(out, /error\.generic is not feature/, "shared keys have two parts");
  });
  it("sync check finds a bundled copy that differs", () => {
    assert.match(texts(syncCheck(dir)), /differs from shared\/copy\/en\.json: /);
  });
  it("sync check passes when the bytes match, and reports a missing file", () => {
    const same = mkdtempSync(join(tmpdir(), "hiy-sync-"));
    try {
      for (const f of ["shared/copy/en.json", "ios/Packages/HiyKit/Sources/HiyCore/Resources/copy-en.json"]) {
        mkdirSync(dirname(join(same, f)), { recursive: true });
        writeFileSync(join(same, f), '{"a.b.c":"x"}\n');
      }
      execFileSync("git", ["init", "-q"], { cwd: same });
      execFileSync("git", ["add", "-A"], { cwd: same });
      assert.deepEqual(syncCheck(same), []);
      rmSync(join(same, "shared/copy/en.json"));
      assert.match(texts(syncCheck(same)), /missing/);
    } finally {
      rmSync(same, { recursive: true, force: true });
    }
  });
  it("spray lint finds the reserved word anywhere but the glossary", () => {
    const out = texts(sprayLint(dir));
    assert.match(out, /docs\/notes\.md:1 /);
    assert.doesNotMatch(out, /GLOSSARY/);
  });
});

describe("glossary lint: payment (W3)", () => {
  it("is retired outside the chain layer", async () => {
    const { retiredWordsIn } = await import("./lint-lib.mjs");
    assert.deepEqual(retiredWordsIn("struct PaymentCard {}").map((h) => h.word), ["payment"]);
    assert.deepEqual(retiredWordsIn("let refreshPayments = 1").map((h) => h.word), ["payments"]);
    assert.deepEqual(retiredWordsIn("let hiyCard = 1"), []);
  });
});

describe("web screens (D-112)", () => {
  it("reads TypeScript literals, drops interpolations and comments, and leaves URLs alone", () => {
    assert.deepEqual(tsLiterals("t(\"home.list.title\", { name })"), ["home.list.title"]);
    assert.deepEqual(tsLiterals("const a = 'x', b = `y ${z} w`;"), ["x", "y   w"]);
    assert.deepEqual(tsLiterals('const u = "https://hiy-passkey.vercel.app"; // "ignored"'), ["https://hiy-passkey.vercel.app"]);
    assert.deepEqual(tsLiterals("// only a comment"), []);
  });
  it("reads the visible text of an HTML page, not scripts, styles or comments", () => {
    const html = '<!-- a transfer --><title>Hiy</title><style>.a{}</style><script>var x = "transaction";</script><h1>Your money</h1><img alt="A hiyve" src="x.png"><meta name="description" content="Hiy me $20.">';
    assert.deepEqual(htmlTexts(html), ["Hiy", "Your money", "A hiyve", "Hiy me $20."]);
  });

  it("reads copy tokens from a page", () => {
    assert.deepEqual(htmlCopyKeys("<h1>{{copy:web.a.b}}</h1><p>{{copy:web.c.d}} {{tokens}}</p>"), ["web.a.b", "web.c.d"]);
  });

  const dir = mkdtempSync(join(tmpdir(), "hiy-web-lint-"));
  const write = (file, text) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  after(() => rmSync(dir, { recursive: true, force: true }));
  write("shared/copy/en.json", JSON.stringify({ "web.home.title": "Your money, in dollars", "web.home.unused": "Not used anywhere", "web.home.fromPage": "Used by a page", "error.generic": "Oops" }, null, 2));
  write("shared/copy/pending.json", "[]");
  write("ios/Packages/HiyKit/Sources/HiyCore/Resources/copy-en.json", "{}");
  write("web/passkey-domain/src/screens/Home.tsx", [
    'const a = t("web.home.title");',
    'const b = "Send a transfer to a recipient";',
    'const c = "transfer-button"; // a class name is fine',
    "return <p>Pay with USDC</p>;",
    '// const d = "a transaction in a comment";',
    'const e = t("web.home.typo");',
  ].join("\n"));
  write("web/passkey-domain/src/wallet/chain.ts", 'export const FN = "transfer"; // chain code is not screen text\n');
  write("shared/core/src/guard.ts", 'export const TRANSFER_FUNCTION = "transfer";\nconst k = "web.home.unused";\n');
  write("web/passkey-domain/index.html", '<h1>Move a transaction</h1><p>Hiy me $20.</p><p>{{copy:web.home.fromPage}}</p><script>var s = "blockchain";</script>');
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  const texts = (hits) => hits.map((h) => `${h.file}:${h.line} ${h.text}`).join("\n");

  it("copy lint reads web screens and web pages, but not chain code or identifiers", () => {
    const out = texts(copyLint(dir));
    assert.match(out, /Home\.tsx:2 .*transfer/);
    assert.match(out, /Home\.tsx:2 .*recipient/);
    assert.match(out, /Home\.tsx:4 .*USDC/, "JSX text is checked");
    assert.doesNotMatch(out, /Home\.tsx:3 /, "a lowercase class name is not a sentence");
    assert.doesNotMatch(out, /Home\.tsx:5 /, "a comment is not screen text");
    assert.match(out, /index\.html:0 .*transaction/);
    assert.doesNotMatch(out, /blockchain/, "script text is not screen text");
    assert.doesNotMatch(out, /chain\.ts/);
    assert.doesNotMatch(out, /shared\/core/);
  });
  it("key lint counts keys used by web code and the shared core, and refuses an unknown one", () => {
    const out = texts(keyLint(dir));
    assert.match(out, /"web\.home\.typo" is not in en\.json/);
    assert.doesNotMatch(out, /web\.home\.title is not used/, "used by a web screen");
    assert.doesNotMatch(out, /web\.home\.unused is not used/, "used by shared/core");
    assert.doesNotMatch(out, /web\.home\.fromPage is not used/, "used by a {{copy:...}} token in a page");
  });
});
