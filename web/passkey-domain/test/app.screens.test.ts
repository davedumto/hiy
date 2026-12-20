import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";
import { ScreenView, type AppActions } from "../src/components/app/ScreenView.tsx";
import type { Invite } from "../src/invite/invite.ts";
import type { Notice, Screen, TagProblem } from "../src/wallet/onboarding.ts";
import { dollars, formatReadAt, type BalanceState } from "../src/wallet/format.ts";
import { copy, elements, visibleText } from "./helpers.ts";

const noop = (): void => undefined;
const actions: AppActions = { create: noop, recover: noop, retry: noop, saveName: noop, reserveTag: noop, skipTag: noop };
const WALLET = { credentialId: "aa", publicKey: "04" + "00".repeat(64), cAddress: "C" + "A".repeat(55), deployed: true };
const NOW = Date.UTC(2026, 11, 20, 15, 30);

function render(screen: Screen, over: { invite?: Invite; balance?: BalanceState; online?: boolean } = {}): string {
  return renderToStaticMarkup(createElement(ScreenView, { screen, invite: over.invite ?? { kind: "invalid" }, actions, balance: over.balance ?? { kind: "loading" }, online: over.online ?? true, now: NOW }));
}
const text = (html: string): string[] => visibleText(html);
const buttons = (html: string): string[] => elements(html, "button").map((b) => b.text);

const SCREENS: Screen[] = [
  { kind: "booting" }, { kind: "unsupported" }, { kind: "welcome" },
  { kind: "busy", step: "creating" }, { kind: "busy", step: "finding" }, { kind: "busy", step: "deploying" },
  { kind: "setupFailed", reason: "setup" }, { kind: "setupFailed", reason: "save" }, { kind: "conflict" },
  { kind: "name" }, { kind: "tag" }, { kind: "tag", busy: true },
  { kind: "home", wallet: WALLET, tag: "ama" }, { kind: "home", wallet: WALLET, tag: null },
];

describe("the words on every screen", () => {
  it("none uses a word the app never says, and none says Touch ID (the web says Face ID or fingerprint)", () => {
    const notices: Notice[] = ["cancelled", "setup", "notFound", "mismatch", "recoverFailed"];
    const problems: TagProblem[] = ["invalid", "reserved", "taken", "limit", "cancelled", "error"];
    const all = [
      ...SCREENS,
      ...notices.map((notice): Screen => ({ kind: "welcome", notice })),
      ...problems.map((problem): Screen => ({ kind: "tag", problem, tried: "ama", suggestion: "ama1" })),
    ];
    const balances: BalanceState[] = [{ kind: "loading" }, { kind: "unavailable" }, { kind: "fresh", balance: 5_0000000n, readAt: NOW }, { kind: "stale", balance: 5_0000000n, readAt: NOW - 3_600_000 }];
    for (const screen of all) for (const balance of balances) {
      for (const x of text(render(screen, { balance, online: false }))) {
        assert.deepEqual(bannedWordsIn(x), [], `${screen.kind}: ${x}`);
        assert.equal(/touch id/i.test(x), false, x);
      }
    }
  });

  it("no placeholder is left unfilled and no key name leaks onto a screen", () => {
    for (const screen of SCREENS) for (const x of text(render(screen))) {
      assert.equal(/\{[a-z]+\}/i.test(x), false, x);
      assert.equal(/\b(web|onboarding|common|balance)\.[a-z]+\.[a-z]/i.test(x), false, x);
    }
  });
});

describe("the welcome screen", () => {
  it("says Face ID or fingerprint, offers Get Hiy and I already have a Hiy, and nothing else to tap", () => {
    const html = render({ kind: "welcome" });
    assert.ok(text(html).includes("No sign-up. Just your Face ID or fingerprint."));
    assert.deepEqual(buttons(html), [copy["onboarding.welcome.cta"], copy["web.app.welcome.recover"]]);
    assert.equal(elements(html, "h1").length, 1);
  });

  it("each notice shows in an alert, and only one", () => {
    for (const notice of ["cancelled", "setup", "notFound", "mismatch", "recoverFailed"] as const) {
      const html = render({ kind: "welcome", notice });
      assert.equal((html.match(/role="alert"/g) ?? []).length, 1, notice);
    }
    assert.equal((render({ kind: "welcome" }).match(/role="alert"/g) ?? []).length, 0);
  });

  it("a person's invite is shown above the headline; a hiyve or a bad invite adds nothing", () => {
    assert.ok(text(render({ kind: "welcome" }, { invite: { kind: "person", tag: "tobi" } })).includes("@tobi invited you to Hiy"));
    assert.equal(text(render({ kind: "welcome" }, { invite: { kind: "hiyve", id: "0123456789abcdef" } })).some((x) => /invited/.test(x)), false);
    assert.equal(text(render({ kind: "welcome" })).some((x) => /invited/.test(x)), false);
  });

  it("a person invite cannot inject markup: the tag is text", () => {
    const html = render({ kind: "welcome" }, { invite: { kind: "person", tag: "<img src=x>" } });
    assert.equal(html.includes("<img"), false);
  });
});

describe("the other screens", () => {
  it("working screens say what is happening and have nothing to tap", () => {
    assert.ok(text(render({ kind: "busy", step: "finding" })).includes("Finding your Hiy"));
    assert.ok(text(render({ kind: "busy", step: "creating" })).includes("Setting up your Hiy"));
    assert.deepEqual(buttons(render({ kind: "busy", step: "deploying" })), []);
  });

  it("a failed set-up has one button, Try again, and a different message for a save failure", () => {
    for (const reason of ["setup", "save"] as const) {
      const html = render({ kind: "setupFailed", reason });
      assert.deepEqual(buttons(html), ["Try again"]);
      assert.ok(html.includes('role="alert"'));
    }
    assert.notDeepEqual(text(render({ kind: "setupFailed", reason: "setup" })), text(render({ kind: "setupFailed", reason: "save" })));
  });

  it("a conflict explains and offers nothing that could change anything", () => {
    const html = render({ kind: "conflict" });
    assert.deepEqual(buttons(html), []);
    assert.ok(text(html).includes(copy["onboarding.conflict.title"]!));
  });

  it("the name form has a labelled field, Continue and Skip", () => {
    const html = render({ kind: "name" });
    const input = elements(html, "input")[0]!;
    assert.equal(input.attrs["aria-label"], "Your name");
    assert.equal(input.attrs["maxLength"], "40");
    assert.deepEqual(buttons(html), ["Continue", "Skip"]);
  });

  it("the tag form has a labelled field and its buttons are disabled while a request is out", () => {
    const idle = render({ kind: "tag" });
    assert.equal(elements(idle, "input")[0]!.attrs["aria-label"], "your_tag");
    assert.deepEqual(buttons(idle), ["Get @your_tag", "Not now"]);
    assert.equal(/disabled/.test(idle), false);
    const busy = render({ kind: "tag", busy: true });
    assert.equal(elements(busy, "button").every((b) => "disabled" in b.attrs), true);
  });

  it("a taken tag names it and the suggestion; invalid says the rules; the field is marked invalid", () => {
    const taken = render({ kind: "tag", problem: "taken", tried: "ama", suggestion: "ama1" });
    assert.ok(text(taken).includes("@ama is taken. Try @ama1?"));
    assert.equal(elements(taken, "input")[0]!.attrs["aria-invalid"], "true");
    assert.ok(text(render({ kind: "tag", problem: "invalid" })).includes("Use 3 to 20 letters, numbers or underscores."));
    assert.equal(elements(render({ kind: "tag" }), "input")[0]!.attrs["aria-invalid"], "false");
  });

  it("an unsupported browser is told what to try", () => {
    assert.ok(text(render({ kind: "unsupported" })).includes(copy["web.app.unsupported.body"]!));
  });
});

describe("home", () => {
  const home = (balance: BalanceState, over: { tag?: string | null; online?: boolean } = {}): string =>
    render({ kind: "home", wallet: WALLET, tag: over.tag === undefined ? "ama" : over.tag }, { balance, online: over.online ?? true });

  it("shows the balance in dollars and the tag", () => {
    const html = home({ kind: "fresh", balance: 12_5000000n, readAt: NOW });
    assert.ok(text(html).includes("$12.50"));
    assert.ok(text(html).includes("Your tag is @ama"));
    assert.equal(text(html).some((x) => /last known/i.test(x)), false);
  });

  it("a real zero reads $0.00", () => {
    assert.ok(text(home({ kind: "fresh", balance: 0n, readAt: NOW })).includes("$0.00"));
  });

  it("an old balance is marked as the last known one with when it was read, and is not shown as current", () => {
    const html = home({ kind: "stale", balance: 7_0000000n, readAt: NOW - 3 * 3_600_000 }, { online: false });
    assert.ok(text(html).includes("$7"));
    assert.ok(text(html).some((x) => x.startsWith("Last known balance · As of ")));
    assert.ok(text(html).includes("You're offline"));
  });

  it("when there is no balance to show, it says unavailable, never $0.00", () => {
    const html = home({ kind: "unavailable" });
    assert.ok(text(html).includes("Balance unavailable"));
    assert.equal(text(html).some((x) => x.includes("$0")), false);
  });

  it("while loading it says Updating, not zero", () => {
    const html = home({ kind: "loading" });
    assert.ok(text(html).includes("Updating..."));
    assert.equal(text(html).some((x) => x.includes("$")), false);
  });

  it("without a tag it says so; online has no offline notice", () => {
    assert.ok(text(home({ kind: "loading" }, { tag: null })).includes("You have no tag yet"));
    assert.equal(text(home({ kind: "loading" })).includes("You're offline"), false);
  });

  it("says test mode (Hiy is on the test network)", () => {
    assert.ok(text(home({ kind: "loading" })).includes("Test mode"));
  });
});

describe("amounts and times", () => {
  it("dollars: zero, cents, thousands, and a sub-cent amount shows all it needs", () => {
    assert.equal(dollars(0n), "$0.00");
    assert.equal(dollars(20_0000000n), "$20");
    assert.equal(dollars(20_5000000n), "$20.50");
    assert.equal(dollars(1_234_567_0000000n), "$1,234,567");
    assert.equal(dollars(1n), "$0.0000001");
  });
  it("a time today is just the time; another day has the date", () => {
    assert.equal(formatReadAt(NOW - 3 * 3_600_000, NOW, "en-US", "UTC"), "12:30 PM");
    assert.equal(formatReadAt(NOW - 86_400_000, NOW, "en-US", "UTC"), "Dec 19, 3:30 PM");
  });
});
