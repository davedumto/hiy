"use client";
/**
 * The page's 3D layer: one fixed canvas that draws the phone and the laptop over the sections, plus the screens they wear and the
 * demo that drives them. The heavy parts (three.js, the two models) load after the page has painted, so the words are readable first.
 * Without WebGL, or if the models do not load, the same two screens show in plain frames.
 */
import { useEffect, useRef } from "react";
import { getDemo, resetDemo } from "./demoStore.ts";
import type { ScreenLabels } from "./labels.ts";

export const MODEL_URLS = { phone: "/models/phone.glb", mac: "/models/mac.glb" } as const;

export function LandingScene({ labels }: { labels: ScreenLabels }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const root = canvas.current?.closest<HTMLElement>(".lp");
    if (!root) return;
    let cancelled = false;
    let stop = (): void => {};
    void (async () => {
      const [{ createScreens }, { startScene }] = await Promise.all([import("./screens.js"), import("./scene.js")]);
      if (cancelled) return;
      const demo = getDemo();
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const byId = (id: string): HTMLElement | null => root.querySelector<HTMLElement>(`#${id}`);
      const screens = createScreens({
        demo, labels, reduceMotion, now: () => performance.now() / 1000,
        chips: { open: byId("m-open"), hiy: byId("m-hiy"), expand: byId("m-exp"), collapse: byId("m-col") },
      });
      const stopScene = startScene({ root, demo, screens, reduceMotion, models: MODEL_URLS });
      const stopAmbient = demo.startAmbient({ reduceMotion, hidden: () => document.hidden, random: Math.random });
      stop = () => { stopAmbient(); stopScene(); screens.dispose(); };
    })();
    return () => { cancelled = true; stop(); resetDemo(); };
  }, [labels]);
  return <canvas id="gl" ref={canvas} aria-hidden="true" />;
}
