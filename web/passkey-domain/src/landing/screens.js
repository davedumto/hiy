// The two screens the 3D layer wears: the iPhone's (600 by 1296) and the MacBook's (1512 by 982), each drawn on a 2D canvas that
// becomes a texture. They read the shared demo state (demo.ts), so a hiy sent on one shows on the other. Ported from the design
// bundle with its drawing code unchanged; what changed is where the words and the numbers come from: the words are the app's own
// copy (`labels`), the sample data is demoContent.ts, and money is whole cents.
import { HIYVE_MEMBERS, HIYVE_NAME, HIYVE_SEATS, HIYVE_TOTAL_CENTS, MAC_ASK, MAC_SEND, ME, PEOPLE, ROWS } from "./demoContent.ts";
import { HIYVE_SHARE_CENTS, fill, money } from "./demo.ts";

const W = 600, H = 1296;
const MW = 1512, MH = 982, MQ = 1.5;
const FONT = '-apple-system,BlinkMacSystemFont,"SF Pro Display","Segoe UI",Roboto,system-ui,sans-serif';
const MENU_NAMES = ["File", "Edit", "View", "Window", "Help"];
const ease = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/**
 * @param {object} o
 * @param {import("./demo.ts").Demo} o.demo
 * @param {Record<string,string>} o.labels   the app's words, with {name}-style placeholders left in
 * @param {() => number} o.now               seconds on the demo clock
 * @param {boolean} o.reduceMotion
 * @param {Record<"open"|"hiy"|"expand"|"collapse", HTMLElement | null>} o.chips   the buttons under the laptop
 */
export function createScreens({ demo: S, labels: L, now, reduceMotion, chips }) {
  const disposers = [];
  const person = (name) => PEOPLE[name] ?? { letter: name[0] ?? "?", colour: "#48484A" };
  const statusText = (card, who) => card.status === "waiting" ? fill(L.askWaiting, { name: who }) : L[{ sending: "sending", sent: "sent", paid: "paid", received: "received", short: "didntSend" }[card.status]];
  const titleOf = (card, who) => fill(card.kind === "out" ? L.sentTitle : card.kind === "in" ? L.receivedTitle : L.askTitle, { name: who });
  const listPreview = (name) => {
    if (name === HIYVE_NAME) return fill(L.hiyvePreview, { settled: money(S.seatsPaid() * HIYVE_SHARE_CENTS), total: money(HIYVE_TOTAL_CENTS) });
    const card = S.lastCard(name);
    if (!card) return L.noMessages;
    return card.kind === "in" ? fill(L.receivedPreview, { name, amount: money(card.cents) }) : card.kind === "ask" ? fill(L.askPreview, { amount: money(card.cents) }) : fill(L.sentPreview, { name, amount: money(card.cents) });
  };
  const clock = () => { const d = new Date(); let h = d.getHours(); const m = d.getMinutes(); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return h + ":" + String(m).padStart(2, "0") + " " + ap; };

  /* ---------- phone screen ---------- */
  const phone = document.createElement("canvas"); phone.width = W; phone.height = H;
  const g = phone.getContext("2d");
  const f = (w, s) => { g.font = w + " " + s + "px " + FONT; };
  const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
  const txt = (s, x, y, col, al) => { g.fillStyle = col; g.textAlign = al || "left"; g.fillText(s, x, y); };
  function avatar(name, x, y, r) {
    const q = person(name);
    g.fillStyle = q.colour;
    if (q.square) { rr(x - r, y - r, r * 2, r * 2, r * 0.45); g.fill(); } else { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
    f(700, r * 0.9); txt(q.letter, x, y + r * 0.32, "#F2F2F7", "center");
  }
  function statusBar() {
    f(650, 26); txt(clock().replace(/ [AP]M/, ""), 70, 58, "#F2F2F7");
    g.fillStyle = "#000"; rr(W / 2 - 62, 24, 124, 38, 19); g.fill();
    g.fillStyle = "#F2F2F7"; for (let i = 0; i < 4; i++) g.fillRect(452 + i * 9, 52 - i * 5, 6, 6 + i * 5);
    rr(498, 36, 46, 22, 7); g.strokeStyle = "#F2F2F7"; g.lineWidth = 2; g.stroke(); g.fillRect(502, 40, 32, 14);
  }
  function balanceCard(y, big) {
    const fl = Math.max(0, 1 - (now() - S.flash) / 1.2);
    g.fillStyle = "#2E2714"; rr(30, y, 540, big ? 170 : 150, 36); g.fill();
    g.strokeStyle = fl > 0 ? `rgba(232,196,96,${0.45 + fl * 0.55})` : "#6E5A28"; g.lineWidth = 2 + fl * 2; g.stroke();
    g.save(); rr(30, y, 540, big ? 170 : 150, 36); g.clip(); g.fillStyle = "rgba(255,255,255,.045)";
    g.beginPath(); g.arc(510, y + 20, 110, 0, 7); g.fill(); g.beginPath(); g.arc(470, y + 170, 70, 0, 7); g.fill(); g.restore();
    f(500, 26); txt(L.yourHiy, 64, y + 52, "#CDBF9A"); f(800, 64); txt(money(S.balance), 62, y + 128, "#F2F2F7");
  }
  function pills(y, h) {
    g.fillStyle = "#F2F2F7"; rr(30, y, 262, h, h / 2); g.fill(); g.fillStyle = "rgba(255,255,255,.12)"; rr(308, y, 262, h, h / 2); g.fill();
    f(750, 32); txt(L.hiy, 161, y + h / 2 + 11, "#111", "center"); txt(L.ask, 439, y + h / 2 + 11, "#F2F2F7", "center");
  }
  function drawHome() {
    g.fillStyle = ME.colour; g.beginPath(); g.arc(70, 150, 34, 0, 7); g.fill(); f(700, 30.6); txt(ME.letter, 70, 160.9, "#F2F2F7", "center");
    f(800, 40); txt(ME.name, 122, 164, "#F2F2F7");
    g.strokeStyle = "#8E8E93"; g.lineWidth = 3; g.beginPath(); g.arc(540, 150, 17, 0, 7); g.stroke(); g.beginPath(); g.arc(540, 150, 6, 0, 7); g.stroke();
    balanceCard(206, true); pills(400, 78);
    f(600, 28); txt(L.hiys, 40, 536, "#8E8E93");
    ROWS.forEach((p, i) => {
      const y = 600 + i * 124;
      if (p === S.who && S.view === "home") { g.fillStyle = "rgba(255,255,255,.06)"; rr(24, y - 52, 552, 110, 28); g.fill(); }
      avatar(p, 80, y, 40); f(750, 32); txt(p, 140, y - 6, "#F2F2F7");
      const full = listPreview(p); let s = full; g.font = "400 26px " + FONT;
      while (g.measureText(s).width > 400 && s.length > 4) s = s.slice(0, -2);
      if (s !== full) s += "…";
      txt(s, 140, y + 32, "#AEAEB2");
    });
  }
  function card(c, y) {
    const h = 212, a = ease((now() - c.born) / 0.55), dy = (1 - a) * 90;
    g.save(); g.globalAlpha = Math.max(0, a); g.translate(0, dy);
    if (c.kind === "ask") { g.setLineDash([12, 10]); g.strokeStyle = "rgba(255,255,255,.35)"; g.lineWidth = 3; rr(36, y, 528, h, 40); g.stroke(); g.setLineDash([]); }
    else { g.fillStyle = c.kind === "out" ? "rgba(255,255,255,.11)" : "rgba(255,255,255,.07)"; rr(36, y, 528, h, 40); g.fill(); }
    f(800, 58); txt(money(c.cents), 72, y + 74, "#F2F2F7");
    f(750, 30); txt(titleOf(c, S.who), 72, y + 116, "#F2F2F7");
    f(400, 27); txt(c.why, 72, y + 148, "#D1D1D6");
    const st = statusText(c, S.who); f(650, 24); const w = g.measureText(st).width + 36;
    const pending = c.status === "sending" || c.status === "waiting";
    g.fillStyle = c.status === "short" ? "rgba(229,72,77,.25)" : c.status === "paid" ? "rgba(201,165,74,.3)" : "rgba(255,255,255,.12)"; rr(72, y + 164, w, 36, 18); g.fill();
    txt(st, 72 + 18, y + 190, pending ? "#AEAEB2" : "#F2F2F7");
    if (pending) { const k = (now() * 3) % 3; for (let i = 0; i < 3; i++) { g.fillStyle = `rgba(242,242,247,${i <= k ? 0.9 : 0.25})`; g.beginPath(); g.arc(72 + w + 18 + i * 14, y + 182, 4, 0, 7); g.fill(); } }
    f(400, 22); txt(c.time, 528, y + 190, "#8E8E93", "right");
    g.restore();
  }
  function drawThread() {
    f(400, 46); txt("‹", 40, 166, "#F2F2F7"); avatar(S.who, 104, 150, 36);
    f(800, 36); txt(S.who, 154, 146, "#F2F2F7"); f(400, 23); txt(L.threadSubtitle, 154, 178, "#AEAEB2");
    balanceCard(214, false);
    const list = (S.cards[S.who] || []).slice(-3);
    const y = 1124 - list.length * 228;
    f(600, 22); txt(L.today, W / 2, y - 8, "#8E8E93", "center");
    list.forEach((c, i) => card(c, y + i * 228));
    g.fillStyle = "rgba(255,255,255,.08)"; rr(30, 1148, 450, 80, 40); g.fill(); f(400, 28); txt(L.notePlaceholder, 64, 1198, "#8E8E93");
    g.fillStyle = "#F2F2F7"; g.beginPath(); g.arc(530, 1188, 40, 0, 7); g.fill();
    g.strokeStyle = "#111"; g.lineWidth = 5; g.lineCap = "round"; g.beginPath(); g.moveTo(530, 1206); g.lineTo(530, 1170); g.moveTo(516, 1183); g.lineTo(530, 1170); g.lineTo(544, 1183); g.stroke();
  }
  let hv = 0.5; // the hiyve's bar and total ease toward the real value
  function drawHiyve() {
    f(400, 46); txt("‹", 40, 166, "#F2F2F7"); avatar(HIYVE_NAME, 104, 150, 36);
    f(800, 36); txt(HIYVE_NAME, 154, 146, "#F2F2F7"); f(400, 23); txt(fill(L.hiyveMembers, { count: HIYVE_SEATS }), 154, 178, "#AEAEB2");
    const n = S.seatsPaid(), target = n / HIYVE_SEATS;
    hv += (target - hv) * 0.12; if (Math.abs(target - hv) < 0.002) hv = target;
    f(800, 84); txt(money(Math.round(hv * HIYVE_TOTAL_CENTS / 100) * 100), W / 2, 340, "#F2F2F7", "center");
    f(400, 28); txt(fill(L.hiyveProgress, { settled: n, total: HIYVE_SEATS }), W / 2, 384, "#AEAEB2", "center");
    g.fillStyle = "rgba(255,255,255,.1)"; rr(40, 420, 520, 20, 10); g.fill();
    g.fillStyle = hv > 0.995 ? "#C9A54A" : "#F2F2F7"; rr(40, 420, Math.max(20, 520 * hv), 20, 10); g.fill();
    g.fillStyle = "rgba(255,255,255,.06)"; rr(30, 480, 540, 4 * 112 + 20, 36); g.fill();
    HIYVE_MEMBERS.forEach((m, i) => {
      const y = 546 + i * 112;
      g.fillStyle = m.colour; g.beginPath(); g.arc(86, y, 34, 0, 7); g.fill(); f(700, 30); txt(m.letter, 86, y + 10, "#F2F2F7", "center");
      f(700, 30); txt(m.name, 138, y - 4, "#F2F2F7"); f(400, 24); txt(money(HIYVE_SHARE_CENTS), 138, y + 30, "#AEAEB2");
      const ok = S.hiyve.paid[i]; f(650, 24); const s = ok ? L.paid : L.waiting; const w = g.measureText(s).width + 34;
      g.fillStyle = ok ? "rgba(255,255,255,.14)" : "transparent"; rr(540 - w, y - 20, w, 40, 20); g.fill();
      if (!ok) { g.strokeStyle = "rgba(255,255,255,.25)"; g.lineWidth = 2; g.stroke(); }
      txt(s, 540 - w / 2, y + 8, ok ? "#F2F2F7" : "#8E8E93", "center");
      if (i < 3) { g.fillStyle = "rgba(255,255,255,.08)"; g.fillRect(138, y + 56, 410, 2); }
    });
    if (S.hiyve.done) {
      g.globalAlpha = ease(now() - S.hiyve.done); g.fillStyle = "#2E2714"; rr(30, 1010, 540, 110, 36); g.fill();
      g.strokeStyle = "#C9A54A"; g.lineWidth = 2; g.stroke(); f(750, 32); txt(L.hiyveSettled, W / 2, 1076, "#F2F2F7", "center"); g.globalAlpha = 1;
    } else {
      g.fillStyle = "#F2F2F7"; rr(30, 1030, 540, 90, 45); g.fill(); f(750, 32); txt(fill(L.payShare, { amount: money(HIYVE_SHARE_CENTS) }), W / 2, 1086, "#111", "center");
    }
  }
  function drawToast() {
    const t = S.toast; if (!t) return;
    const age = now() - t.born; if (age > 3.6) { S.toast = null; return; }
    const a = age < 0.4 ? ease(age / 0.4) : age > 3.1 ? 1 - ease((age - 3.1) / 0.5) : 1;
    const y = -150 + a * 226;
    const text = t.kind === "in" ? fill(L.receivedPreview, { name: t.who, amount: money(t.cents) }) : t.who + " · " + L.paid;
    const sub = t.kind === "in" ? t.why : money(t.cents) + " · " + t.why;
    g.fillStyle = "#2C2C2E"; rr(20, y, 560, 124, 36); g.fill();
    g.fillStyle = "#000"; rr(44, y + 24, 76, 76, 20); g.fill(); f(800, 26); txt(L.brand, 82, y + 71, "#F2F2F7", "center");
    f(750, 27); txt(text, 140, y + 56, "#F2F2F7"); f(400, 24); txt(sub, 140, y + 92, "#AEAEB2");
  }
  function drawPhone() {
    g.fillStyle = "#161618"; g.fillRect(0, 0, W, H);
    statusBar();
    if (S.view === "thread") drawThread(); else if (S.view === "hiyve") drawHiyve(); else drawHome();
    drawToast();
    g.fillStyle = "rgba(242,242,247,.8)"; rr(W / 2 - 70, H - 26, 140, 8, 4); g.fill();
  }

  /* ---------- MacBook screen ---------- */
  const macCanvas = document.createElement("canvas"); macCanvas.width = MW * MQ; macCanvas.height = MH * MQ;
  const m = macCanvas.getContext("2d");
  const M = { mode: "closed", open: 0, cur: { x: 756, y: 560 }, to: null, click: 0, hits: [], hover: false, lid: 0, wall: null, auto: false };
  const mf = (w, sz) => { m.font = w + " " + sz + "px " + FONT; };
  const mr = (x, y, w, h, r) => { m.beginPath(); m.roundRect(x, y, w, h, r); };
  const mt = (s, x, y, c, al) => { m.fillStyle = c; m.textAlign = al || "left"; m.fillText(s, x, y); };
  function mav(name, x, y, r) {
    const q = person(name);
    m.fillStyle = q.colour; if (q.square) { mr(x - r, y - r, r * 2, r * 2, r * 0.42); m.fill(); } else { m.beginPath(); m.arc(x, y, r, 0, 7); m.fill(); }
    mf(700, r * 0.9); mt(q.letter, x, y + r * 0.32, "#F2F2F7", "center");
  }
  function hit(id, x, y, w, h) {
    const T = m.getTransform(), a = T.transformPoint({ x, y }), b = T.transformPoint({ x: x + w, y: y + h });
    M.hits.push({ id, x: a.x / MQ, y: a.y / MQ, w: (b.x - a.x) / MQ, h: (b.y - a.y) / MQ });
  }
  function mbal(x, y, w, h, big) {
    const fl = Math.max(0, 1 - (now() - S.flash) / 1.2);
    m.fillStyle = "#3A3019"; mr(x, y, w, h, 22); m.fill(); m.strokeStyle = fl > 0 ? `rgba(232,196,96,${0.5 + fl * 0.5})` : "#7A6430"; m.lineWidth = 1.5 + fl * 2; m.stroke();
    m.save(); mr(x, y, w, h, 22); m.clip(); m.fillStyle = "rgba(255,255,255,.05)";
    m.beginPath(); m.arc(x + w - 50, y + 20, big ? 80 : 60, 0, 7); m.fill(); m.beginPath(); m.arc(x + w - 150, y + h + 10, 50, 0, 7); m.fill(); m.restore();
    mf(500, big ? 15 : 14); mt(L.yourHiy, x + 22, y + (big ? 30 : 26), "#CDBF9A"); mf(800, big ? 36 : 28); mt(money(S.balance), x + 20, y + (big ? 70 : 58), "#F2F2F7");
  }
  function msub(name) { let s = listPreview(name); mf(400, 14); while (m.measureText(s).width > 270 && s.length > 4) s = s.slice(0, -2); return s; }
  function corner(x, y, exp) {
    m.strokeStyle = "#C7C7CC"; m.lineWidth = 2; m.beginPath();
    if (exp) { m.moveTo(x - 8, y - 3); m.lineTo(x - 8, y - 8); m.lineTo(x - 3, y - 8); m.moveTo(x + 8, y + 3); m.lineTo(x + 8, y + 8); m.lineTo(x + 3, y + 8); }
    else { m.moveTo(x - 3, y - 8); m.lineTo(x - 3, y - 3); m.lineTo(x - 8, y - 3); m.moveTo(x + 3, y + 8); m.lineTo(x + 3, y + 3); m.lineTo(x + 8, y + 3); }
    m.stroke();
  }
  function gear(x, y) { m.strokeStyle = "#C7C7CC"; m.lineWidth = 2; m.beginPath(); m.arc(x, y, 9, 0, 7); m.stroke(); m.beginPath(); m.arc(x, y, 3.5, 0, 7); m.stroke(); }
  function menubar() {
    m.fillStyle = "rgba(0,0,0,.55)"; m.fillRect(0, 0, MW, 34);
    mf(700, 16); mt(L.brand, 22, 23, "#F2F2F7"); mf(400, 15); MENU_NAMES.forEach((w, i) => mt(w, 70 + i * 62, 23, "#E5E5EA"));
    m.fillStyle = "#000"; mr(MW / 2 - 92, -10, 184, 44, 12); m.fill();
    if (M.mode !== "closed") { m.fillStyle = "rgba(255,255,255,.22)"; mr(1068, 4, 44, 26, 7); m.fill(); }
    m.fillStyle = "#F2F2F7"; m.beginPath(); m.arc(1090, 17, 12, 0, 7); m.fill(); mf(800, 9.5); mt(L.brand, 1090, 20.5, "#000", "center"); hit("icon", 1066, 0, 48, 34);
    m.strokeStyle = "#E5E5EA"; m.lineWidth = 2; for (let i = 0; i < 3; i++) { m.beginPath(); m.arc(1146, 24, 4 + i * 5, -2.4, -0.74); m.stroke(); }
    mr(1176, 10, 28, 14, 4); m.stroke(); m.fillStyle = "#E5E5EA"; m.fillRect(1179, 13, 18, 8);
    const d = new Date(); mf(500, 15); mt(d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }).replace(",", "") + "  " + clock(), 1492, 23, "#F2F2F7", "right");
  }
  function popover() {
    const a = ease((now() - M.open) / 0.28); if (a <= 0) return;
    const ox = 874, oy = 44, w = 432, h = 588;
    m.save(); m.globalAlpha = a; m.translate(ox + w / 2, oy); m.scale(0.96 + 0.04 * a, 0.96 + 0.04 * a); m.translate(-(ox + w / 2), -oy + (1 - a) * -10);
    m.fillStyle = "rgba(30,30,32,.94)"; mr(ox, oy, w, h, 34); m.fill(); m.strokeStyle = "rgba(255,255,255,.16)"; m.lineWidth = 1.5; m.stroke();
    m.fillStyle = ME.colour; m.beginPath(); m.arc(ox + 42, oy + 44, 22, 0, 7); m.fill(); mf(700, 19); mt(ME.letter, ox + 42, oy + 51, "#F2F2F7", "center");
    mf(800, 23); mt(ME.name, ox + 76, oy + 52, "#F2F2F7");
    corner(ox + 344, oy + 44, true); hit("expand", ox + 326, oy + 26, 36, 36); gear(ox + 392, oy + 44);
    mbal(ox + 14, oy + 82, w - 28, 78, false);
    m.fillStyle = "#F2F2F7"; mr(ox + 14, oy + 174, 196, 42, 21); m.fill(); m.fillStyle = "rgba(255,255,255,.12)"; mr(ox + 222, oy + 174, 196, 42, 21); m.fill();
    mf(750, 18); mt(L.hiy, ox + 112, oy + 201, "#111", "center"); mt(L.ask, ox + 320, oy + 201, "#F2F2F7", "center"); hit("phiy", ox + 14, oy + 174, 196, 42); hit("pask", ox + 222, oy + 174, 196, 42);
    mf(600, 15); mt(L.hiys, ox + 30, oy + 248, "#8E8E93");
    ROWS.forEach((p, i) => {
      const y = oy + 290 + i * 68;
      if (p === S.who) { m.fillStyle = "rgba(255,255,255,.07)"; mr(ox + 16, y - 30, w - 32, 62, 18); m.fill(); }
      mav(p, ox + 50, y, 23); mf(750, 18); mt(p, ox + 86, y - 4, "#F2F2F7"); mf(400, 14); mt(msub(p), ox + 86, y + 18, "#AEAEB2"); hit("row:" + p, ox + 16, y - 30, w - 32, 62);
    });
    const y = oy + 290 + 4 * 68; m.strokeStyle = "#C9A54A"; m.lineWidth = 2; m.beginPath();
    for (let k = 0; k < 6; k++) { const an = Math.PI / 3 * k + Math.PI / 6; m.lineTo(ox + 50 + Math.cos(an) * 12, y + Math.sin(an) * 12); }
    m.closePath(); m.stroke(); m.strokeStyle = "rgba(255,255,255,.2)"; m.beginPath(); m.arc(ox + 50, y, 23, 0, 7); m.stroke();
    mf(700, 17); mt(L.startHiyve, ox + 86, y - 3, "#F2F2F7"); mf(400, 13); mt(L.startHiyveBody, ox + 86, y + 17, "#AEAEB2");
    m.restore();
  }
  function windowUI() {
    const a = ease((now() - M.open) / 0.32); if (a <= 0) return;
    const x = 232, y = 104, w = 1048, h = 700;
    m.save(); m.globalAlpha = a; m.translate(x + w / 2, y - 14); m.scale(0.86, 0.86); m.translate(-(x + w / 2), -y); m.translate(x + w / 2, y + h / 2); m.scale(0.92 + 0.08 * a, 0.92 + 0.08 * a); m.translate(-(x + w / 2), -(y + h / 2));
    m.fillStyle = "rgba(26,26,28,.96)"; mr(x, y, w, h, 24); m.fill(); m.strokeStyle = "rgba(255,255,255,.16)"; m.lineWidth = 1.5; m.stroke();
    m.fillStyle = "rgba(255,255,255,.03)"; mr(x, y, 420, h, 24); m.fill(); m.fillStyle = "rgba(255,255,255,.08)"; m.fillRect(x + 420, y, 1.5, h);
    ["#FF5F57", "#FEBC2E", "#28C840"].forEach((c, i) => { m.fillStyle = c; m.beginPath(); m.arc(x + 26 + i * 22, y + 28, 7, 0, 7); m.fill(); }); hit("close", x + 14, y + 16, 24, 24);
    m.strokeStyle = "#C7C7CC"; m.lineWidth = 2; m.beginPath(); m.arc(x + 290, y + 28, 8, 0, 7); m.moveTo(x + 296, y + 34); m.lineTo(x + 302, y + 40); m.moveTo(x + 332, y + 20); m.lineTo(x + 332, y + 36); m.moveTo(x + 324, y + 28); m.lineTo(x + 340, y + 28); m.stroke(); gear(x + 370, y + 28);
    m.fillStyle = ME.colour; m.beginPath(); m.arc(x + 402, y + 28, 12, 0, 7); m.fill();
    mbal(x + 16, y + 58, 388, 124, true);
    m.fillStyle = "#F2F2F7"; mr(x + 36, y + 136, 130, 34, 17); m.fill(); m.fillStyle = "rgba(255,255,255,.14)"; mr(x + 176, y + 136, 112, 34, 17); m.fill();
    mf(700, 15); mt(L.addMoney, x + 101, y + 158, "#111", "center"); mt(L.cashOut, x + 232, y + 158, "#F2F2F7", "center");
    mf(600, 16); mt(L.hiys, x + 26, y + 214, "#8E8E93");
    ROWS.forEach((p, i) => {
      const yy = y + 252 + i * 64;
      if (p === S.who) { m.fillStyle = "rgba(255,255,255,.07)"; mr(x + 12, yy - 30, 396, 60, 16); m.fill(); }
      mav(p, x + 48, yy, 22); mf(750, 17); mt(p, x + 82, yy - 4, "#F2F2F7"); mf(400, 14); mt(msub(p), x + 82, yy + 17, "#AEAEB2"); hit("row:" + p, x + 12, yy - 30, 396, 60);
    });
    const rx = x + 446;
    mav(S.who, rx + 24, y + 46, 24); mf(800, 24); mt(S.who, rx + 60, y + 44, "#F2F2F7"); mf(400, 15); mt(L.threadSubtitle, rx + 60, y + 66, "#AEAEB2");
    m.fillStyle = "#F2F2F7"; mr(x + w - 196, y + 28, 64, 36, 18); m.fill(); m.fillStyle = "rgba(255,255,255,.14)"; mr(x + w - 124, y + 28, 64, 36, 18); m.fill();
    mf(700, 16); mt(L.hiy, x + w - 164, y + 52, "#111", "center"); mt(L.ask, x + w - 92, y + 52, "#F2F2F7", "center"); hit("whiy", x + w - 196, y + 28, 64, 36); hit("wask", x + w - 124, y + 28, 64, 36);
    corner(x + w - 30, y + 46, false); hit("collapse", x + w - 48, y + 28, 36, 36);
    const list = (S.cards[S.who] || []).slice(-3);
    list.forEach((c, i) => {
      const yy = y + 96 + i * 198, al = ease((now() - c.born) / 0.5);
      m.save(); m.globalAlpha = a * Math.max(0, al); m.translate(0, (1 - al) * 40);
      mf(600, 14); mt(L.today, rx + 290, yy + 14, "#8E8E93", "center");
      if (c.kind === "ask") { m.setLineDash([8, 7]); m.strokeStyle = "rgba(255,255,255,.3)"; m.lineWidth = 2; mr(rx, yy + 24, 580, 166, 26); m.stroke(); m.setLineDash([]); }
      else { m.fillStyle = c.kind === "out" ? "rgba(255,255,255,.1)" : "rgba(255,255,255,.065)"; mr(rx, yy + 24, 580, 166, 26); m.fill(); }
      mf(800, 40); mt(money(c.cents), rx + 26, yy + 76, "#F2F2F7"); mf(750, 19); mt(titleOf(c, S.who), rx + 26, yy + 106, "#F2F2F7");
      mf(400, 17); mt(c.why, rx + 26, yy + 130, "#D1D1D6"); mf(650, 14);
      const st = statusText(c, S.who), sw = m.measureText(st).width + 26;
      m.fillStyle = c.status === "short" ? "rgba(229,72,77,.25)" : c.status === "paid" ? "rgba(201,165,74,.3)" : "rgba(255,255,255,.12)"; mr(rx + 26, yy + 142, sw, 26, 13); m.fill(); mt(st, rx + 39, yy + 160, "#F2F2F7");
      mf(400, 13); mt(c.time, rx + 556, yy + 160, "#8E8E93", "right");
      m.restore();
    });
    m.restore();
  }
  function macToast() {
    const t = S.toast; if (!t) return; const age = now() - t.born; if (age > 3.6) return;
    const a = age < 0.4 ? ease(age / 0.4) : age > 3.1 ? 1 - ease((age - 3.1) / 0.5) : 1;
    const x = MW - 370 + (1 - a) * 390, y = 46;
    const text = t.kind === "in" ? fill(L.receivedPreview, { name: t.who, amount: money(t.cents) }) : t.who + " · " + L.paid;
    const sub = t.kind === "in" ? t.why : money(t.cents) + " · " + t.why;
    m.fillStyle = "rgba(40,40,42,.96)"; mr(x, y, 356, 76, 18); m.fill(); m.fillStyle = "#000"; mr(x + 14, y + 14, 48, 48, 12); m.fill(); mf(800, 15); mt(L.brand, x + 38, y + 44, "#F2F2F7", "center");
    mf(700, 15); mt(text, x + 74, y + 34, "#F2F2F7"); mf(400, 14); mt(sub, x + 74, y + 56, "#AEAEB2");
  }
  function cursorDraw() {
    const c = M.cur;
    if (M.to) { const k = ease((now() - M.to.t0) / M.to.d); c.x = M.to.x0 + (M.to.x - M.to.x0) * k; c.y = M.to.y0 + (M.to.y - M.to.y0) * k; if (k >= 1) M.to = null; }
    const ca = now() - M.click; if (ca < 0.45) { m.strokeStyle = `rgba(255,255,255,${0.6 * (1 - ca / 0.45)})`; m.lineWidth = 3; m.beginPath(); m.arc(c.x, c.y, 8 + ca * 60, 0, 7); m.stroke(); }
    m.save(); m.translate(c.x, c.y); m.scale(1.25, 1.25); m.beginPath(); m.moveTo(0, 0); m.lineTo(0, 22); m.lineTo(5.5, 17); m.lineTo(9.5, 25.5); m.lineTo(13, 24); m.lineTo(9, 15.5); m.lineTo(16.5, 15.5); m.closePath();
    m.fillStyle = "#fff"; m.fill(); m.strokeStyle = "#000"; m.lineWidth = 1.4; m.stroke(); m.restore();
  }
  function drawMac() {
    M.hits = []; m.setTransform(MQ, 0, 0, MQ, 0, 0);
    if (M.wall) { const iw = M.wall.width, ih = M.wall.height, sc = Math.max(MW / iw, MH / ih); m.drawImage(M.wall, (MW - iw * sc) / 2, (MH - ih * sc) / 2, iw * sc, ih * sc); }
    else { m.fillStyle = "#0B0B0C"; m.fillRect(0, 0, MW, MH); }
    menubar();
    if (M.mode === "pop") popover(); else if (M.mode === "win") windowUI();
    macToast(); cursorDraw();
  }

  /* ---------- what a click on the Mac does ---------- */
  let pausedAt = -99;
  const fixed = { icon: [1090, 17], phiy: [986, 240], pask: [1194, 240], expand: [1218, 70], whiy: [1116, 150], collapse: [1250, 150] };
  function macAct(id) {
    M.click = now();
    if (id === "icon") { M.mode = M.mode === "pop" ? "closed" : "pop"; M.open = now(); }
    else if (id === "expand") { M.mode = "win"; M.open = now(); }
    else if (id === "collapse") { M.mode = "pop"; M.open = now(); }
    else if (id === "close") M.mode = "closed";
    else if (id === "phiy" || id === "whiy") S.send(id === "phiy" ? MAC_SEND.to : S.who === HIYVE_NAME ? MAC_SEND.to : S.who, MAC_SEND.cents, MAC_SEND.why);
    else if (id === "pask" || id === "wask") S.ask(id === "pask" ? MAC_ASK.popover : S.who === HIYVE_NAME ? MAC_ASK.fallback : S.who, MAC_ASK.cents, MAC_ASK.why);
    else if (id.startsWith("row:")) {
      S.who = id.slice(4);
      if (S.who === HIYVE_NAME) S.runHiyve(); else { S.view = "thread"; }
      if (M.mode === "pop") { M.mode = "win"; M.open = now(); }
    }
    else if (id === "desk" && M.mode === "pop") M.mode = "closed";
  }
  function macClick(x, y) {
    const h = [...M.hits].reverse().find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    pausedAt = now(); M.auto = false; macAct(h ? h.id : "desk");
  }
  function macMove(x, y) { M.to = null; M.cur.x = x; M.cur.y = y; pausedAt = now(); M.auto = false; }
  function moveTo(id, d) {
    const h = M.hits.find((r) => r.id === id), p = h ? [h.x + h.w / 2 - 6, h.y + h.h / 2 - 4] : fixed[id];
    if (!p) return; M.to = { x0: M.cur.x, y0: M.cur.y, x: p[0] + 6, y: p[1] + 4, t0: now(), d: d || 0.7 };
  }

  /* ---------- the demo loop and the four buttons under the laptop ---------- */
  const highlight = (name) => Object.entries(chips).forEach(([k, el]) => el?.setAttribute("aria-pressed", String(k === name)));
  let demoOn = false, timers = [];
  const CYCLE = [
    [0, () => moveTo("phiy", 0.7)], [800, () => { highlight("hiy"); macAct("phiy"); }],
    [2300, () => moveTo("expand", 0.6)], [3000, () => { highlight("expand"); macAct("expand"); }],
    [5600, () => moveTo("collapse", 0.7)], [6300, () => { highlight("collapse"); macAct("collapse"); }],
    [7700, () => moveTo("icon", 0.6)], [8400, () => { highlight("open"); macAct("icon"); }], [9400, () => macAct("icon")],
  ];
  function runCycle() {
    timers.forEach(clearTimeout); timers = [];
    if (!demoOn) return;
    if (now() - pausedAt < 8) { timers.push(setTimeout(runCycle, 1500)); return; }
    M.auto = true;
    CYCLE.forEach(([ms, fn]) => timers.push(setTimeout(() => { if (demoOn && M.auto) fn(); }, ms)));
    timers.push(setTimeout(runCycle, 10600));
  }
  function macDemo(on) {
    if (on === demoOn) return; demoOn = on;
    if (on) { if (M.mode === "closed") { M.mode = "pop"; M.open = now() - 1; } highlight("open"); if (!reduceMotion) runCycle(); }
    else { timers.forEach(clearTimeout); timers = []; }
  }
  const buttons = {
    open: () => { if (M.mode !== "closed") M.mode = "closed"; moveTo("icon", 0.4); setTimeout(() => macAct("icon"), 420); },
    expand: () => { if (M.mode !== "pop") { M.mode = "pop"; M.open = now(); } moveTo("expand", 0.4); setTimeout(() => macAct("expand"), 420); },
    collapse: () => { if (M.mode !== "win") { M.mode = "win"; M.open = now(); } moveTo("collapse", 0.4); setTimeout(() => macAct("collapse"), 420); },
    hiy: () => { if (M.mode === "closed") { M.mode = "pop"; M.open = now(); } const id = M.mode === "win" ? "whiy" : "phiy"; moveTo(id, 0.4); setTimeout(() => macAct(id), 420); },
  };
  for (const [name, fn] of Object.entries(buttons)) {
    const el = chips[name]; if (!el) continue;
    const onClick = () => { pausedAt = now(); M.auto = false; S.touch(); highlight(name); fn(); };
    el.addEventListener("click", onClick); disposers.push(() => el.removeEventListener("click", onClick));
  }

  return {
    phoneCanvas: phone, macCanvas, mac: M,
    drawPhone, drawMac, macClick, macMove, macDemo,
    /** The size the Mac's canvas is drawn at, before the 1.5x. */
    macSize: { width: MW, height: MH },
    dispose() { macDemo(false); disposers.forEach((d) => d()); },
  };
}
