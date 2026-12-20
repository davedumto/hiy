/**
 * The amount sheet's typing rules (the Mac's keypad): digits and one decimal point, at most two decimals, no leading zeros,
 * never a float. `parse` turns the text into base units (7 decimals) with `bigint`.
 */
import { parseUnits } from "../../../../shared/core/src/index.ts";

export const MAX_DIGITS_BEFORE_POINT = 9;
export const MAX_DECIMALS = 2;

export type Key = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "." | "back";

/** The text after one key press. A key that would make a number the person did not type changes nothing. */
export function press(text: string, key: Key): string {
  if (key === "back") return text.slice(0, -1);
  if (key === ".") return text.includes(".") ? text : text === "" ? "0." : text + ".";
  const point = text.indexOf(".");
  if (point >= 0) return text.length - point - 1 >= MAX_DECIMALS ? text : text + key;
  if (text === "0") return key === "0" ? text : key;
  return text.length >= MAX_DIGITS_BEFORE_POINT ? text : text + key;
}

/** Base units for the typed text; 0n for nothing typed or just a point. */
export function parse(text: string): bigint {
  if (text === "" || text === ".") return 0n;
  return parseUnits(text.endsWith(".") ? text.slice(0, -1) : text);
}

export type AmountProblem = "zero" | "insufficient" | "self" | null;

/** Why this amount cannot go yet. Only a hiy checks the balance; an ask moves no money. */
export function problem(args: { amount: bigint; balance: bigint | null; mode: "hiy" | "ask"; self: boolean }): AmountProblem {
  if (args.self) return "self";
  if (args.amount <= 0n) return "zero";
  if (args.mode === "hiy" && args.balance !== null && args.amount > args.balance) return "insufficient";
  return null;
}
