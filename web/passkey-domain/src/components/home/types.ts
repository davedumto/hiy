import type { Panel, SheetMode, VoiceClip } from "../../home/controller.ts";
import type { Key } from "../../home/amount.ts";
import type { Ask, Bill } from "../../wallet/social.ts";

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
  openPanel(panel: Panel): void;
  closePanel(): void;
  getTestMoney(): void;
  /** Shares a picture the person chose (D-121), or stops sharing it. */
  choosePicture(file: File): void;
  removePicture(): void;
  copyAddress(): void;
  /** Press to record, release to keep. */
  voiceStart(): void;
  voiceEnd(): void;
  removeVoice(): void;
  playVoice(id: string): void;
  // hiyves and bills
  openHiyve(id: string): void;
  openNewHiyve(): void;
  closeNewHiyve(): void;
  setHiyveName(name: string): void;
  addMember(tag: string): void;
  removeMember(address: string): void;
  submitNewHiyve(): void;
  openBill(hiyveId: string): void;
  closeBill(): void;
  setBillTitle(title: string): void;
  setBillTotal(total: string): void;
  toggleOwing(address: string): void;
  setIncludeMe(on: boolean): void;
  submitBill(): void;
  payShare(bill: Bill): void;
  openPicker(hiyveId: string, mode: SheetMode): void;
  closePicker(): void;
  pickMember(address: string): void;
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
