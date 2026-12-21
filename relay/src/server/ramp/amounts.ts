/**
 * Amounts at the edge of the ramp layer (D-124). Inside Hiy a dollar amount is an integer of 1/10,000,000 (a bigint). Linq speaks JSON
 * numbers (`50.0`, `82750.00`, `1655.00`). A number is turned into text the way it was printed, and the text into base units, so no
 * amount ever goes through arithmetic on a float. Naira amounts and rates are kept as decimal text: Hiy does no sums with them.
 */
import { formatUnits, parseUnits } from "../../usdc.js";

export class AmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AmountError";
  }
}

/** A JSON number (or numeric text) as plain decimal text with no exponent: 50 -> "50", 1.22 -> "1.22", 1e-7 -> "0.0000001". */
export function decimalText(value: unknown, what: string): string {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) throw new AmountError(`${what} is not a usable amount`);
    text = String(value);
    if (/e/i.test(text)) text = value.toFixed(20).replace(/0+$/, "").replace(/\.$/, "");
  } else if (typeof value === "string") {
    text = value.trim();
  } else {
    throw new AmountError(`${what} is missing`);
  }
  if (!/^\d+(\.\d+)?$/.test(text)) throw new AmountError(`${what} is not a plain decimal`);
  return text;
}

/** A stablecoin amount from Linq, as base units. More than 7 decimal places is refused rather than rounded. */
export function unitsFrom(value: unknown, what: string): bigint {
  const text = decimalText(value, what);
  const [, fraction = ""] = text.split(".");
  if (fraction.replace(/0+$/, "").length > 7) throw new AmountError(`${what} has more than 7 decimal places`);
  return parseUnits(fraction.length > 7 ? text.slice(0, text.length - (fraction.length - 7)) : text);
}

/** Naira or a rate, as clean decimal text ("82750.00" stays "82750.00"; "1655" stays "1655"). */
export function plainDecimal(value: unknown, what: string): string {
  return decimalText(value, what);
}

/**
 * Base units as the JSON number Linq expects in a request. Exactly the printed form of the amount ("1.5"), so Linq reads back what
 * we meant. Refused for anything that a double cannot hold exactly as printed (it never happens below about 900 million dollars).
 */
export function jsonNumberFor(units: bigint): number {
  const text = formatUnits(units).replace(/\.?0+$/, "");
  const number = Number(text === "" ? "0" : text);
  if (decimalText(number, "amount") !== (text === "" ? "0" : text)) throw new AmountError("amount cannot be sent as a JSON number exactly");
  return number;
}
