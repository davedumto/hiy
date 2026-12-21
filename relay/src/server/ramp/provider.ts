/**
 * What the relay needs from a ramp partner (D-069, D-124). Linq implements it for real money on mainnet; the mock implements it
 * for testnet, where ramps are labelled "Test mode". Amounts of stablecoin are base units (bigint, 7 decimals); naira amounts and
 * rates are decimal text; nothing here is a float.
 */
import type { RampState } from "./states.js";

/** A bank account that `verifyBank` has resolved. Only `verifyBank` can make one, so an off-ramp cannot be created without it (K6). */
declare const verified: unique symbol;
export interface VerifiedBank {
  readonly [verified]: true;
  readonly bankCode: string;
  readonly bankName: string;
  readonly accountNumber: string;
  readonly accountName: string;
}

/** Makes a `VerifiedBank` from what a partner answered. For providers only. */
export function verifiedBank(fields: { bankCode: string; bankName: string; accountNumber: string; accountName: string }): VerifiedBank {
  return Object.freeze({ ...fields }) as unknown as VerifiedBank;
}

/** A label that is safe to keep and to show: the bank name and the last four digits. */
export function maskedBankLabel(bank: { bankName: string; accountNumber: string }): string {
  return `${bank.bankName} ····${bank.accountNumber.slice(-4)}`;
}

export interface NgnRate {
  /** Naira per one US dollar of stablecoin, as decimal text. For display: the rate is locked when an order is made. */
  readonly ngnPerUsd: string;
}

export interface OfframpRequest {
  /** What the person sends, in USDC base units. */
  readonly amountUnits: bigint;
  readonly bank: VerifiedBank;
  /** A classic G address that holds a USDC trustline: the ramp inbox. Linq sweeps a failed order's deposit here. */
  readonly refundAddress: string;
  readonly customerRef: string;
  /** New for every order; the same one only when this order is retried. */
  readonly idempotencyKey: string;
}

export interface OfframpOrder {
  readonly id: string;
  /** Where the USDC must be sent: a classic G address on Stellar, checked before it is returned. */
  readonly depositAddress: string;
  /** Exactly what to send, in base units. */
  readonly amountUnits: bigint;
  readonly amountNgn: string;
  readonly rate: string;
  readonly rawStatus: string;
  readonly state: RampState;
}

export interface OrderStatus {
  readonly id: string;
  readonly rawStatus: string;
  /** `null` when Linq's text is not one the reference lists: the order does not move, the caller raises it. */
  readonly state: RampState | null;
  /** What arrived or was paid, as Linq now reports it. */
  readonly amountUnits: bigint | null;
  readonly amountNgn: string | null;
}

export interface Trustline {
  readonly valid: boolean;
  /** `null` when Linq could not tell (its Stellar lookup was down): the address must not be rejected for that. */
  readonly trustsUsdc: boolean | null;
}

export interface CustomerDetails {
  readonly customerRef: string;
  readonly firstName: string;
  readonly lastName: string;
  /** The person's real email (Linq passes it on to its payment provider). Kept only for the `customerRef` mapping. */
  readonly email: string;
  readonly phone: string;
}

export interface Customer {
  readonly customerRef: string;
  readonly verified: boolean;
}

export interface OnrampRequest {
  readonly customerRef: string;
  /** What the person receives, in USDC base units. */
  readonly amountUnits: bigint;
  /** A classic G address with a USDC trustline: the ramp inbox. */
  readonly walletAddress: string;
  /** Naira per US dollar, as decimal text (`onramp rate`). */
  readonly rate: string;
}

export interface OnrampOrder {
  readonly id: string;
  /** Where the person pays the naira. */
  readonly accountNumber: string;
  readonly bankName: string;
  readonly accountName: string;
  readonly amountNgn: string;
  readonly amountUnits: bigint;
  readonly fee: string;
  /** The naira must arrive before this (Unix seconds). */
  readonly expiresAt: number;
  readonly rawStatus: string;
  readonly state: RampState;
}

export interface RampProvider {
  readonly name: string;
  /** Display only. */
  offrampRate(): Promise<NgnRate>;
  onrampRate(): Promise<NgnRate>;
  verifyBank(input: { bankCode: string; accountNumber: string }): Promise<VerifiedBank>;
  createOfframp(request: OfframpRequest): Promise<OfframpOrder>;
  offrampStatus(id: string): Promise<OrderStatus>;
  trustline(address: string): Promise<Trustline>;
  provisionCustomer(details: CustomerDetails): Promise<Customer>;
  /** The NIN goes to the partner and nowhere else: it is not stored, logged or returned. */
  submitKyc(input: { customerRef: string; nin: string }): Promise<Customer>;
  createOnramp(request: OnrampRequest): Promise<OnrampOrder>;
  onrampStatus(customerRef: string, id: string): Promise<OrderStatus>;
}

/** Why a partner call failed. `maybeDelivered` is true when the request may have reached the partner, so the outcome is not known. */
export type RampFailure = "unauthorized" | "inactive" | "rate_limited" | "invalid" | "not_found" | "unavailable" | "unexpected";

export class RampError extends Error {
  constructor(
    readonly failure: RampFailure,
    message: string,
    readonly options: { status?: number; maybeDelivered?: boolean } = {},
  ) {
    super(message);
    this.name = "RampError";
  }
  get status(): number | undefined { return this.options.status; }
  get maybeDelivered(): boolean { return this.options.maybeDelivered === true; }
}
