/**
 * The chime after a hiy, and the person's choice to have it or not. Sound is its own setting: reduced motion turns off
 * the wave's movement, not the chime, and the chime never plays unless the page is showing.
 */
import type { TextStore } from "../wallet/balance.ts";

export const SOUND_KEY = "hiy-sound";

export function soundEnabled(store: TextStore): boolean {
  return store.get(SOUND_KEY) !== "off";
}

export function setSoundEnabled(store: TextStore, on: boolean): void {
  store.set(SOUND_KEY, on ? "on" : "off");
}

export interface ChimeDeps {
  enabled(): boolean;
  visible(): boolean;
  /** Plays a note: frequency in Hz, start offset and length in seconds. */
  play(frequency: number, startSeconds: number, lengthSeconds: number): void;
}

/** Two rising notes. Returns whether it played. */
export function chime(d: ChimeDeps): boolean {
  if (!d.enabled() || !d.visible()) return false;
  d.play(659.25, 0, 0.14);
  d.play(880, 0.12, 0.3);
  return true;
}

/** The real thing, with Web Audio. A browser without it (or one that refuses to start audio) plays nothing, quietly. */
export function webAudioPlayer(): ChimeDeps["play"] {
  let context: AudioContext | null = null;
  return (frequency, start, length) => {
    try {
      context ??= new AudioContext();
      if (context.state === "suspended") void context.resume();
      const osc = context.createOscillator();
      const gain = context.createGain();
      const at = context.currentTime + start;
      osc.type = "sine";
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
      osc.connect(gain).connect(context.destination);
      osc.start(at);
      osc.stop(at + length + 0.05);
    } catch { /* no sound is better than an error while money is moving */ }
  };
}
