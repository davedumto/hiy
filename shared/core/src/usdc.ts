/**
 * USDC on Stellar has 7 decimals (SPEC 4.1). Every amount is a bigint of base units; floating point is never used for
 * money. Same rules as relay/src/usdc.ts (a test compares the two).
 */
export const USDC_DECIMALS = 7;
export const ONE_USDC: bigint = 10n ** BigInt(USDC_DECIMALS);

/** Largest value that fits Int64, the range SPEC 8 requires for USDC base units. */
export const INT64_MAX: bigint = 2n ** 63n - 1n;

/** Base units -> the 7-decimal string the relay speaks, e.g. 100000000n -> "10.0000000". */
export function formatUnits(base: bigint): string {
  if (base < 0n) throw new RangeError("negative amount");
  if (base > INT64_MAX) throw new RangeError("amount exceeds Int64");
  const whole = base / ONE_USDC;
  const frac = (base % ONE_USDC).toString().padStart(USDC_DECIMALS, "0");
  return `${whole}.${frac}`;
}

/** Decimal string -> base units. Rejects anything that is not a plain non-negative decimal with at most 7 places. */
export function parseUnits(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
  if (!match) throw new SyntaxError(`invalid USDC amount: ${JSON.stringify(text)}`);
  const whole = BigInt(match[1] as string);
  const frac = BigInt((match[2] ?? "").padEnd(USDC_DECIMALS, "0") || "0");
  const base = whole * ONE_USDC + frac;
  if (base > INT64_MAX) throw new RangeError("amount exceeds Int64");
  return base;
}

/**
 * What a person sees: "$20", "$20.50", "$0.07". Whole dollars drop the cents; anything else shows two places, and a
 * sub-cent remainder shows as many as it needs (up to 7) so a displayed amount never hides money.
 */
export function formatDollars(base: bigint): string {
  const [whole, frac] = formatUnits(base).split(".") as [string, string];
  const trimmed = frac.replace(/0+$/, "");
  if (trimmed === "") return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${trimmed.padEnd(2, "0")}`;
}
