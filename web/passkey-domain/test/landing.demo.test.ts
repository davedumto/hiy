import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { t } from "../src/lib/copy.ts";
import { amountText, createDemo, fill, HIYVE_SHARE_CENTS, money, parseAmount, type Demo, type DemoDeps } from "../src/landing/demo.ts";
import { AMBIENT, HIYVE_NAME, HIYVE_TOTAL_CENTS, MAX_DEMO_DOLLARS, START_BALANCE_CENTS } from "../src/landing/demoContent.ts";
import { LABEL_NAMES, screenLabels, tryLabels, ways } from "../src/landing/labels.ts";
import { bannedWordsIn } from "../../../shared/copy/lint-lib.mjs";

/** A demo on a clock the test moves by hand. Timers fire when the clock reaches them, in order. */
function fakeDemo(): { demo: Demo; advance: (seconds: number) => void; clock: { now: number } } {
  const clock = { now: 0 };
  let nextId = 0;
  const timers = new Map<number, { at: number; every?: number; fn: () => void }>();
  const deps: DemoDeps = {
    now: () => clock.now,
    after: (ms, fn) => { const id = nextId++; timers.set(id, { at: clock.now + ms / 1000, fn }); return () => timers.delete(id); },
    every: (ms, fn) => { const id = nextId++; timers.set(id, { at: clock.now + ms / 1000, every: ms / 1000, fn }); return () => timers.delete(id); },
    clockLabel: () => "1:00 PM",
  };
  const advance = (seconds: number): void => {
    const end = clock.now + seconds;
    for (;;) {
      const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, timer] = due;
      clock.now = timer.at;
      if (timer.every) timer.at += timer.every; else timers.delete(id);
      timer.fn();
    }
    clock.now = end;
  };
  return { demo: createDemo(deps), advance, clock };
}

describe("demo money is whole cents", () => {
  it("formats cents as dollars with thousands separators", () => {
    assert.equal(money(0), "$0.00");
    assert.equal(money(5), "$0.05");
    assert.equal(money(2_000), "$20.00");
    assert.equal(money(125_000), "$1,250.00");
    assert.equal(money(500_000), "$5,000.00");
    assert.equal(money(123_456_789), "$1,234,567.89");
    assert.equal(money(-250), "-$2.50");
  });
  it("reads what a person types", () => {
    assert.equal(parseAmount("$20"), 2_000);
    assert.equal(parseAmount("20"), 2_000);
    assert.equal(parseAmount("20.5"), 2_050);
    assert.equal(parseAmount("20.55"), 2_055);
    assert.equal(parseAmount("20.559"), 2_055, "more than two decimals are cut, never rounded up into a different amount");
    assert.equal(parseAmount("$1,250"), 125_000);
    assert.equal(parseAmount(".5"), 50);
  });
  it("is zero when it is not an amount, so the form uses its default", () => {
    for (const text of ["", "abc", "$", "-5", ".", "0"]) assert.equal(parseAmount(text), text === "-5" ? 500 : 0, text);
  });
  it("never goes past the demo's limit, however many digits are typed", () => {
    assert.equal(parseAmount("9999"), MAX_DEMO_DOLLARS * 100);
    assert.equal(parseAmount("10000"), MAX_DEMO_DOLLARS * 100);
    assert.equal(parseAmount("999999999999999999999999"), MAX_DEMO_DOLLARS * 100);
  });
  it("writes an amount back into the box without a needless .00", () => {
    assert.equal(amountText(2_000), "$20");
    assert.equal(amountText(2_050), "$20.50");
    assert.equal(amountText(125_000), "$1,250");
    assert.equal(parseAmount(amountText(2_050)), 2_050);
  });
  it("the hiyve's share times its seats is its total", () => assert.equal(HIYVE_SHARE_CENTS * 4, HIYVE_TOTAL_CENTS));
});

describe("fill", () => {
  it("fills placeholders and leaves unknown ones, so a missing value shows up instead of vanishing", () => {
    assert.equal(fill("You hiy'd {name} {amount}", { name: "Ama", amount: "$3.00" }), "You hiy'd Ama $3.00");
    assert.equal(fill("{name} {other}", { name: "Ama" }), "Ama {other}");
    assert.equal(fill("no placeholders", { name: "x" }), "no placeholders");
  });
});

describe("the demo: a hiy", () => {
  it("shows Sending at once, then Sent and takes the money off the balance", () => {
    const { demo, advance } = fakeDemo();
    demo.send("Ama", 300, "pure water");
    const card = demo.lastCard("Ama")!;
    assert.deepEqual([card.kind, card.status, card.cents, card.why], ["out", "sending", 300, "pure water"]);
    assert.equal(demo.view, "thread");
    assert.equal(demo.who, "Ama");
    assert.equal(demo.balance, START_BALANCE_CENTS);
    advance(0.95);
    assert.equal(card.status, "sent");
    assert.equal(demo.balance, START_BALANCE_CENTS - 300);
    assert.ok(demo.flash > 0, "the balance flashes");
  });
  it("cannot send more than the balance: it says so and the balance does not move", () => {
    const { demo, advance } = fakeDemo();
    demo.send("Ama", START_BALANCE_CENTS + 1, "too much");
    advance(1);
    assert.equal(demo.lastCard("Ama")!.status, "short");
    assert.equal(demo.balance, START_BALANCE_CENTS);
  });
  it("can send exactly the whole balance", () => {
    const { demo, advance } = fakeDemo();
    demo.send("Ama", START_BALANCE_CENTS, "everything");
    advance(1);
    assert.equal(demo.lastCard("Ama")!.status, "sent");
    assert.equal(demo.balance, 0);
  });
  it("starts a chat with someone who has none", () => {
    const { demo } = fakeDemo();
    demo.send("@new", 100, "hi");
    assert.equal(demo.cards["@new"]!.length, 1);
  });
});

describe("the demo: an ask, a hiy that arrives, and the hiyve", () => {
  it("an ask waits, then is paid: the balance goes up and a toast shows", () => {
    const { demo, advance } = fakeDemo();
    demo.ask("@zoobz", 1_500, "cab back home");
    const card = demo.lastCard("@zoobz")!;
    assert.equal(card.status, "waiting");
    advance(2.2);
    assert.equal(card.status, "waiting");
    advance(0.2);
    assert.equal(card.status, "paid");
    assert.equal(demo.balance, START_BALANCE_CENTS + 1_500);
    assert.deepEqual([demo.toast!.kind, demo.toast!.who, demo.toast!.cents], ["askPaid", "@zoobz", 1_500]);
  });
  it("a hiy that arrives adds a received card, the money and a toast", () => {
    const { demo } = fakeDemo();
    demo.incoming("Ama", 300, "suya change");
    assert.equal(demo.lastCard("Ama")!.status, "received");
    assert.equal(demo.balance, START_BALANCE_CENTS + 300);
    assert.equal(demo.toast!.kind, "in");
  });
  it("the hiyve starts two seats in, fills the other two in turn, and is settled only when all four are in", () => {
    const { demo, advance } = fakeDemo();
    demo.runHiyve();
    assert.equal(demo.view, "hiyve");
    assert.equal(demo.seatsPaid(), 2);
    advance(1.5);
    assert.equal(demo.seatsPaid(), 3);
    assert.equal(demo.hiyve.done, 0, "not settled with three");
    advance(1.2);
    assert.equal(demo.seatsPaid(), 4);
    assert.ok(demo.hiyve.done > 0, "settled with four");
  });
  it("running the hiyve again starts it over", () => {
    const { demo, advance } = fakeDemo();
    demo.runHiyve(); advance(3);
    demo.runHiyve();
    assert.equal(demo.seatsPaid(), 2);
    assert.equal(demo.hiyve.done, 0);
  });
  it("stopping the demo cancels what was waiting, so a page that is left does not keep playing", () => {
    const { demo, advance } = fakeDemo();
    demo.send("Ama", 300, "x"); demo.ask("@zoobz", 100, "y"); demo.runHiyve();
    demo.dispose();
    advance(10);
    assert.equal(demo.lastCard("Ama")!.status, "sending");
    assert.equal(demo.seatsPaid(), 2);
    assert.equal(demo.balance, START_BALANCE_CENTS);
  });
  it("tells a listener when something changed, and stops when it unsubscribes", () => {
    const { demo } = fakeDemo();
    let calls = 0;
    const off = demo.subscribe(() => calls++);
    demo.incoming("Ama", 100, "x");
    off();
    demo.incoming("Ama", 100, "x");
    assert.equal(calls, 1);
  });
});

describe("the demo: hiys that arrive by themselves", () => {
  const options = { reduceMotion: false, hidden: () => false, random: () => 0.9 };
  it("sends the first hiy shortly after the page loads, if nobody has touched it", () => {
    const { demo, advance } = fakeDemo();
    demo.startAmbient(options);
    advance(2.3);
    assert.equal(demo.view, "thread");
    assert.equal(demo.lastCard("@zoobz")!.kind, "out");
  });
  it("holds back while a person is using the page", () => {
    const { demo, advance, clock } = fakeDemo();
    demo.startAmbient(options);
    clock.now = 2; demo.touch();
    advance(0.5);
    assert.equal(demo.cards["@zoobz"]!.length, 2, "the first hiy waited");
    advance(8);
    assert.equal(demo.cards["@zoobz"]!.length, 2, "the next waited too: they touched the page less than 7 seconds ago");
  });
  it("then brings a hiy in every eight quiet seconds, in order", () => {
    const { demo, advance } = fakeDemo();
    demo.startAmbient(options);
    advance(8.1);
    assert.equal(demo.toast!.who, AMBIENT[0]!.from);
    advance(8);
    assert.equal(demo.toast!.who, AMBIENT[1]!.from);
  });
  it("does nothing while the tab is hidden", () => {
    const { demo, advance } = fakeDemo();
    demo.startAmbient({ ...options, hidden: () => true });
    advance(17);
    assert.equal(demo.toast, null);
  });
  it("does nothing at all for someone who asked for less motion", () => {
    const { demo, advance } = fakeDemo();
    demo.startAmbient({ ...options, reduceMotion: true });
    advance(30);
    assert.equal(demo.toast, null);
    assert.equal(demo.balance, START_BALANCE_CENTS);
  });
  it("can be stopped", () => {
    const { demo, advance } = fakeDemo();
    const stop = demo.startAmbient(options);
    stop();
    advance(30);
    assert.equal(demo.toast, null);
  });
});

describe("the words on the demo come from the app's own copy", () => {
  const labels = screenLabels();
  it("has every label the drawing code reads, none empty", () => {
    for (const name of LABEL_NAMES) assert.ok(labels[name].length > 0, name);
    assert.equal(Object.keys(labels).length, LABEL_NAMES.length);
  });
  it("is the same words the Mac app shows", () => {
    assert.equal(labels.yourHiy, t("balance.header.label"));
    assert.equal(labels.paid, "Paid");
    assert.equal(labels.hiyveSettled, "Sweet. Everyone's in.");
  });
  it("keeps the {name}-style placeholders for the drawing code to fill, and only the ones it fills", () => {
    const wanted: Record<string, string[]> = {
      sentTitle: ["name"], receivedTitle: ["name"], askTitle: ["name"], askWaiting: ["name"], sentPreview: ["name", "amount"], receivedPreview: ["name", "amount"],
      askPreview: ["amount"], hiyvePreview: ["settled", "total"], hiyveMembers: ["count"], hiyveProgress: ["settled", "total"], payShare: ["amount"],
    };
    for (const [name, placeholders] of Object.entries(wanted)) {
      const found = [...labels[name as keyof typeof labels].matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      assert.deepEqual(found.sort(), [...placeholders].sort(), name);
    }
    for (const name of LABEL_NAMES.filter((n) => !(n in wanted))) assert.equal(/\{\w+\}/.test(labels[name]), false, `${name} has an unexpected placeholder`);
  });
  it("fills into the sentences the Mac app shows", () => {
    assert.equal(fill(labels.sentPreview, { name: "Ama", amount: money(300) }), "You hiy'd Ama $3.00");
    assert.equal(fill(labels.hiyvePreview, { settled: money(2 * HIYVE_SHARE_CENTS), total: money(HIYVE_TOTAL_CENTS) }), "Hiyve · $2,500.00 of $5,000.00");
    assert.equal(fill(labels.payShare, { amount: money(HIYVE_SHARE_CENTS) }), "Pay my $1,250.00");
  });
  it("uses no banned word", () => {
    for (const [name, text] of Object.entries({ ...labels, ...tryLabels() })) assert.deepEqual(bannedWordsIn(text), [], name);
  });
  it("the three tabs are Hiy, Ask and Hiyves, each with three steps built from the sample data", () => {
    const list = ways();
    assert.deepEqual(list.map((w) => w.id), ["hiy", "ask", "hiyve"]);
    assert.deepEqual(list.map((w) => w.tab), ["Hiy", "Ask", "Hiyves"]);
    assert.deepEqual(list[0]!.steps, ["Pick @zoobz", "$20 for suya on Friday", "Sent, with the note"]);
    assert.deepEqual(list[1]!.steps, ["Ask @zoobz for $15", "They see why", "Paid, and your balance updates"]);
    assert.deepEqual(list[2]!.steps, [`${HIYVE_NAME}, $5,000`, "Everyone pays their share", "Settled"]);
    for (const way of list) for (const text of [way.title, way.body, ...way.steps]) assert.deepEqual(bannedWordsIn(text), [], text);
  });
});
