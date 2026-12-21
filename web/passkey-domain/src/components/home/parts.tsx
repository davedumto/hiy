import { createContext, useContext, type ReactNode } from "react";
import type { AmountProblem } from "../../home/amount.ts";
import type { HomeState } from "../../home/controller.ts";
import { initialOf, tintIndex } from "../../home/preview.ts";
import type { Face } from "../../home/threads.ts";
import { t } from "../../lib/copy.ts";
import { colors } from "../../lib/tokens.ts";
import type { HomeActions, VoiceUi } from "./types.ts";

export interface HomeViewProps {
  state: HomeState;
  faces: Face[];
  nameOf(address: string): string | null;
  now: number;
  actions: HomeActions;
  voice: VoiceUi;
  soundOn: boolean;
  /** A short line that comes and goes (the link was copied). */
  notice?: string | null;
  /** The amount the sheet would send, and why it cannot yet. */
  sheetAmount: bigint;
  sheetProblem: AmountProblem;
}

const TINTS = colors.tints;

export const displayName = (nameOf: HomeViewProps["nameOf"], address: string): string => nameOf(address) ?? t("balance.history.someone");

// --- small parts -------------------------------------------------------------------------------------------------------

/** The pictures people shared, by address (data: URLs). The home view provides them; without them an avatar is its letter. */
export const PicturesContext = createContext<Readonly<Record<string, string>>>({});

export function Avatar({ address, name, size = "md" }: { address: string; name: string | null; size?: "sm" | "md" | "lg" | "xl" }): ReactNode {
  const tint = TINTS[tintIndex(address, TINTS.length)]!;
  const picture = useContext(PicturesContext)[address];
  if (picture !== undefined) return <img className={`hy-avatar ${size} photo`} src={picture} alt="" width={48} height={48} />;
  return <span className={`hy-avatar ${size}`} style={{ background: tint }} aria-hidden="true">{initialOf(name)}</span>;
}

/** A capsule with the state in words (StatusChip). */
export function StatusChip({ children, tone }: { children: ReactNode; tone?: "plain" | "honey" }): ReactNode {
  return <span className={`hy-chip${tone === "honey" ? " honey" : ""}`}>{children}</span>;
}

