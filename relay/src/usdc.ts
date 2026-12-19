/**
 * USDC on Stellar uses 7 decimals (SPEC 4.1). All amounts are bigint base units.
 * Floating point is never used for money.
 */
export const USDC_DECIMALS = 7;
export const ONE_USDC: bigint = 10n ** BigInt(USDC_DECIMALS);

/** Largest value that fits Int64, the range SPEC 8 requires for USDC base units. */
export const INT64_MAX: bigint = 2n ** 63n - 1n;

/** Base units -> classic-operation string, e.g. 100000000n -> "10.0000000". */
export function formatUnits(base: bigint): string {
  if (base < 0n) throw new RangeError("negative amount");
  if (base > INT64_MAX) throw new RangeError("amount exceeds Int64");
  const whole = base / ONE_USDC;
  const frac = (base % ONE_USDC).toString().padStart(USDC_DECIMALS, "0");
  return `${whole}.${frac}`;
}

/** Decimal string -> base units. Rejects anything that is not a plain non-negative decimal. */
export function parseUnits(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
  if (!match) throw new SyntaxError(`invalid USDC amount: ${JSON.stringify(text)}`);
  const whole = BigInt(match[1] as string);
  const frac = BigInt((match[2] ?? "").padEnd(USDC_DECIMALS, "0") || "0");
  const base = whole * ONE_USDC + frac;
  if (base > INT64_MAX) throw new RangeError("amount exceeds Int64");
  return base;
}
