import type { SheetMode, VoiceClip } from "../../home/controller.ts";
import type { Key } from "../../home/amount.ts";
import type { Ask } from "../../wallet/social.ts";

/** Everything the home screen can ask for. The page wires these to the controller; tests wire them to spies. */
export interface HomeActions {
  select(address: string | null): void;
  openSheet(to: string, mode: SheetMode): void;
  closeSheet(): void;
  key(key: Key): void;
  setReason(text: string): void;
  setMode(mode: SheetMode): void;
  submit(): void;
  find(text: string): void;
  unlock(): void;
  payAsk(ask: Ask): void;
  declineAsk(ask: Ask): void;
  cancelAsk(ask: Ask): void;
  dismissSuccess(): void;
  toggleSound(): void;
  shareTag(): void;
  /** Press to record, release to keep. */
  voiceStart(): void;
  voiceEnd(): void;
  removeVoice(): void;
  playVoice(id: string): void;
}

export interface VoiceUi {
  /** "idle" | "recording" | "loading" for the sheet's hold button. */
  recorder: "idle" | "recording";
  /** The key of a recording problem to show, or null. */
  problem: string | null;
  /** The note being played, and the one being fetched. */
  playing: string | null;
  loading: string | null;
}

export type { VoiceClip };
