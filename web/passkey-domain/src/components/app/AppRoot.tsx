"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseInviteQuery, type Invite } from "../../invite/invite.ts";
import { t } from "../../lib/copy.ts";
import { browserTextStore, loadBalance } from "../../wallet/balance.ts";
import { createBrowserOnboarding, createBrowserRelay } from "../../wallet/browser.ts";
import type { BalanceState } from "../../wallet/format.ts";
import type { Onboarding, Screen } from "../../wallet/onboarding.ts";
import { ScreenView, type AppActions } from "./ScreenView.tsx";

const REFRESH_MS = 15_000;

/** The web app: owns the one `Onboarding`, the balance and the online flag, and hands them to the pure `ScreenView`. */
export default function AppRoot() {
  const [screen, setScreen] = useState<Screen>({ kind: "booting" });
  const [invite, setInvite] = useState<Invite>({ kind: "invalid" });
  const [balance, setBalance] = useState<BalanceState>({ kind: "loading" });
  const [online, setOnline] = useState(true);
  const [now, setNow] = useState(0);
  const controller = useRef<Onboarding | null>(null);
  const relay = useMemo(() => (typeof window === "undefined" ? null : createBrowserRelay()), []);
  const texts = useMemo(() => (typeof window === "undefined" ? null : browserTextStore()), []);

  useEffect(() => {
    // The invite rides in the address; it is read once, kept in memory, and taken out of the address bar and history.
    setInvite(parseInviteQuery(window.location.search));
    if (window.location.search !== "") window.history.replaceState(null, "", window.location.pathname);
    setNow(Date.now());
    setOnline(navigator.onLine);
    const o = createBrowserOnboarding(t("onboarding.passkey.name"));
    controller.current = o;
    const stop = o.subscribe(setScreen);
    void o.boot();
    const up = (): void => setOnline(true);
    const down = (): void => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      stop();
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  // Opens with no connection after the first visit (D-110). Only on the real site, never under `next dev`.
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
    }
  }, []);

  const address = screen.kind === "home" ? screen.wallet.cAddress : null;
  const refresh = useCallback(async () => {
    if (address === null || relay === null || texts === null) return;
    const view = await loadBalance(relay, texts, address);
    setBalance(view);
    setNow(Date.now());
  }, [address, relay, texts]);

  useEffect(() => {
    if (address === null) return;
    void refresh();
    // Faster while the page is showing, paused while it is hidden (battery and data matter on a phone).
    const tick = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, REFRESH_MS);
    const visible = (): void => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", visible);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", visible);
    };
  }, [address, refresh]);

  const actions: AppActions = useMemo(() => ({
    create: () => void controller.current?.create(),
    recover: () => void controller.current?.recover(),
    retry: () => void controller.current?.retry(),
    saveName: (name) => void controller.current?.saveName(name),
    reserveTag: (tag) => void controller.current?.reserveTag(tag),
    skipTag: () => void controller.current?.skipTag(),
  }), []);

  return <ScreenView screen={screen} invite={invite} actions={actions} balance={balance} online={online} now={now} />;
}
