import type { HomeActions } from "./types.ts";

const noop = (): void => undefined;

/** Actions that do nothing: the design page's buttons, and a base for tests to override. */
export const noopActions: HomeActions = {
  select: noop, openSheet: noop, closeSheet: noop, key: noop, setReason: noop, setMode: noop, submit: noop, find: noop, unlock: noop, payAsk: noop, declineAsk: noop, cancelAsk: noop,
  dismissSuccess: noop, toggleSound: noop, shareTag: noop, openPanel: noop, closePanel: noop, getTestMoney: noop, copyAddress: noop, voiceStart: noop, voiceEnd: noop, removeVoice: noop, playVoice: noop,
  openHiyve: noop, openNewHiyve: noop, closeNewHiyve: noop, setHiyveName: noop, addMember: noop, removeMember: noop, submitNewHiyve: noop,
  openBill: noop, closeBill: noop, setBillTitle: noop, setBillTotal: noop, toggleOwing: noop, setIncludeMe: noop, submitBill: noop, payShare: noop,
  openPicker: noop, closePicker: noop, pickMember: noop, choosePicture: noop, removePicture: noop,
};
