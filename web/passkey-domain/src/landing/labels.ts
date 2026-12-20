/**
 * The words the landing page's interactive pieces need, read from the app's own copy (shared/copy/en.json) on the server and handed
 * to the browser as plain strings, so the page's script never loads the whole copy file. Templates keep their {name}-style
 * placeholders; the drawing code fills them with sample data.
 */
import { t } from "../lib/copy.ts";
import { HIYVE_NAME, HIYVE_TOTAL_CENTS, WAY_SCRIPTS } from "./demoContent.ts";
import { amountText } from "./demo.ts";

/** A copy template with its placeholders left in, as {name}. */
const template = (key: string, ...names: string[]): string => t(key, Object.fromEntries(names.map((n) => [n, `{${n}}`])));

export const LABEL_NAMES = [
  "brand", "yourHiy", "hiys", "hiy", "ask", "today", "addMoney", "cashOut", "startHiyve", "startHiyveBody", "threadSubtitle", "notePlaceholder",
  "noMessages", "sentTitle", "receivedTitle", "askTitle", "askWaiting", "sent", "received", "paid", "sending", "waiting", "didntSend",
  "sentPreview", "receivedPreview", "askPreview", "hiyvePreview", "hiyveMembers", "hiyveProgress", "payShare", "hiyveSettled",
] as const;
export type LabelName = (typeof LABEL_NAMES)[number];
export type ScreenLabels = Readonly<Record<LabelName, string>>;

/** The words drawn on the demo phone and the demo Mac. */
export function screenLabels(): ScreenLabels {
  return {
    brand: t("common.brand"),
    yourHiy: t("balance.header.label"),
    hiys: t("home.list.title"),
    hiy: t("home.actions.hiy"),
    ask: t("home.actions.ask"),
    today: t("common.today"),
    addMoney: t("balance.actions.addMoney"),
    cashOut: t("balance.actions.cashOut"),
    startHiyve: t("hiyve.create.title"),
    startHiyveBody: t("home.actions.hiyve.body"),
    threadSubtitle: t("home.thread.subtitle.person"),
    notePlaceholder: t("home.note.add"),
    noMessages: t("home.list.preview.empty"),
    sentTitle: template("hiy.card.sentTitle", "name"),
    receivedTitle: template("hiy.card.receivedTitle", "name"),
    askTitle: template("ask.card.mine", "name"),
    askWaiting: template("ask.status.open", "name"),
    sent: t("hiy.card.sent"),
    received: t("hiy.card.received"),
    paid: t("ask.status.paid"),
    sending: t("common.sending"),
    waiting: t("web.landing.demo.waiting"),
    didntSend: t("common.didntSend"),
    sentPreview: template("hiy.send.success.title", "name", "amount"),
    receivedPreview: template("notify.hiy.title", "name", "amount"),
    askPreview: template("ask.preview.mine", "amount"),
    hiyvePreview: template("home.list.preview.hiyve", "settled", "total"),
    hiyveMembers: template("hiyve.sample.members", "count"),
    hiyveProgress: template("hiyve.card.progress", "settled", "total"),
    payShare: template("hiyve.card.pay", "amount"),
    hiyveSettled: t("hiyve.settled.title"),
  };
}

export interface TryLabels { title: string; who: string; amount: string; reason: string; hiy: string; ask: string; demo: string; sentStatus: string; askStatus: string }

/** The words of the try-it form. */
export function tryLabels(): TryLabels {
  return {
    title: t("web.landing.try.title"),
    who: t("web.landing.try.who"),
    amount: t("web.landing.try.amount"),
    reason: t("web.landing.try.reason"),
    hiy: t("home.actions.hiy"),
    ask: t("home.actions.ask"),
    demo: t("web.landing.try.demo"),
    sentStatus: template("hiy.send.success.title", "name", "amount"),
    askStatus: template("ask.preview.mine", "amount"),
  };
}

export type WayId = "hiy" | "ask" | "hiyve";
export interface WayView { id: WayId; tab: string; title: string; body: string; steps: [string, string, string] }

/** The three tabs: Hiy, Ask and Hiyves, each with the app's own words and three steps drawn from the sample data. */
export function ways(): WayView[] {
  return [
    {
      id: "hiy", tab: t("home.actions.hiy"), title: t("web.landing.features.hiy.title"), body: t("web.landing.features.hiy.body"),
      steps: [
        t("web.landing.ways.hiy.step1", { name: WAY_SCRIPTS.hiy.to }),
        t("web.landing.ways.hiy.step2", { amount: amountText(WAY_SCRIPTS.hiy.cents), reason: WAY_SCRIPTS.hiy.why }),
        t("web.landing.ways.hiy.step3"),
      ],
    },
    {
      id: "ask", tab: t("home.actions.ask"), title: t("web.landing.features.ask.title"), body: t("web.landing.features.ask.body"),
      steps: [
        t("web.landing.ways.ask.step1", { name: WAY_SCRIPTS.ask.to, amount: amountText(WAY_SCRIPTS.ask.cents) }),
        t("web.landing.ways.ask.step2"),
        t("web.landing.ways.ask.step3"),
      ],
    },
    {
      id: "hiyve", tab: t("web.landing.nav.hiyves"), title: t("web.landing.features.hiyve.title"), body: t("web.landing.features.hiyve.body"),
      steps: [
        t("web.landing.ways.hiyve.step1", { title: HIYVE_NAME, total: amountText(HIYVE_TOTAL_CENTS) }),
        t("web.landing.ways.hiyve.step2"),
        t("web.landing.ways.hiyve.step3"),
      ],
    },
  ];
}
