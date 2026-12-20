"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseInviteQuery, type Invite } from "../../invite/invite.ts";
import { t } from "../../lib/copy.ts";
import { createBrowserOnboarding } from "../../wallet/browser.ts";
import type { Onboarding, Screen } from "../../wallet/onboarding.ts";
import { Page } from "../Chrome.tsx";
import HomeScreen from "../home/HomeScreen.tsx";
import { ScreenView, type AppActions } from "./ScreenView.tsx";

/** The web app: owns the one `Onboarding`, the balance and the online flag, and hands them to the pure `ScreenView`. */
export default function AppRoot() {
  const [screen, setScreen] = useState<Screen>({ kind: "booting" });
  const [invite, setInvite] = useState<Invite>({ kind: "invalid" });
  const controller = useRef<Onboarding | null>(null);

  useEffect(() => {
    // The invite rides in the address; it is read once, kept in memory, and taken out of the address bar and history.
    setInvite(parseInviteQuery(window.location.search));
    if (window.location.search !== "") window.history.replaceState(null, "", window.location.pathname);
    const o = createBrowserOnboarding(t("onboarding.passkey.name"));
    controller.current = o;
    const stop = o.subscribe(setScreen);
    void o.boot();
    return stop;
  }, []);

  // Opens with no connection after the first visit (D-110). Only on the real site, never under `next dev`.
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
    }
  }, []);

  const actions: AppActions = useMemo(() => ({
    create: () => void controller.current?.create(),
    recover: () => void controller.current?.recover(),
    retry: () => void controller.current?.retry(),
    saveName: (name) => void controller.current?.saveName(name),
    reserveTag: (tag) => void controller.current?.reserveTag(tag),
    skipTag: () => void controller.current?.skipTag(),
  }), []);

  // The signed-in home is the whole window, like the Mac's; every other screen sits in the site's page.
  if (screen.kind === "home") return <HomeScreen wallet={screen.wallet} tag={screen.tag} invite={invite} />;
  return <Page><ScreenView screen={screen} invite={invite} actions={actions} /></Page>;
}
