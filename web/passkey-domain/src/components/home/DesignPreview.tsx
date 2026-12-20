"use client";
/** `/design?screen=thread`: the home with sample data and inert buttons, for comparing with the Mac's design screens. */
import { useEffect, useState } from "react";
import { buildFaces } from "../../home/threads.ts";
import { problem } from "../../home/amount.ts";
import { DESIGN_SCREENS, SAMPLE_NOW, designState, type DesignScreen } from "../../home/fixtures.ts";
import { parse } from "../../home/amount.ts";
import { t } from "../../lib/copy.ts";
import { HomeView } from "./HomeView.tsx";
import { noopActions } from "./noopActions.ts";

export default function DesignPreview() {
  const [screen, setScreen] = useState<DesignScreen>("list");
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get("screen");
    if ((DESIGN_SCREENS as readonly string[]).includes(asked ?? "")) setScreen(asked as DesignScreen);
  }, []);
  const state = designState(screen);
  const faces = buildFaces(state.me.address, state.hiys, state.asks);
  const amount = state.sheet === null ? 0n : state.sheet.lockedAmount ?? parse(state.sheet.text);
  const balance = state.balance.kind === "fresh" || state.balance.kind === "stale" ? state.balance.balance : null;
  return (
    <>
      <HomeView
        state={state} faces={faces} nameOf={(a) => state.tags[a] ?? null} now={SAMPLE_NOW} actions={noopActions}
        voice={{ recorder: "idle", problem: null, playing: null, loading: null }} soundOn
        sheetAmount={amount} sheetProblem={state.sheet === null ? null : problem({ amount, balance, mode: state.sheet.mode, self: false })}
      />
      <p className="hy-sample">{t("common.sample.label")}</p>
    </>
  );
}
