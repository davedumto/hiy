/**
 * The Linq adapter (D-124). It speaks only what the Linq reference (llms-full.txt, fetched 2026-12-21) states, and checks what comes
 * back before anything is sent to an address Linq named. Mainnet only: there is no sandbox, so this is never pointed at a real order
 * by a test. The API key is held here and sent only in the `X-API-Key` header; it is never put in a message, a log line or an error.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { MAINNET_USDC_ISSUER } from "../../stellar.js";
import { AmountError, jsonNumberFor, plainDecimal, unitsFrom } from "./amounts.js";
import {
  RampError, verifiedBank,
  type Customer, type CustomerDetails, type NgnRate, type OfframpOrder, type OfframpRequest, type OnrampOrder, type OnrampRequest,
  type OrderStatus, type RampProvider, type Trustline, type VerifiedBank,
} from "./provider.js";
import { mapStatus, type Direction } from "./states.js";

/** The base URL the reference gives. Whether it is permanent is a question for Linq (docs/ops/linq-harness.md). */
export const LINQ_BASE_URL = "https://confidential-brianna-uselinq-52e2b233.koyeb.app";

export interface LinqOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  /** Waits between retries. Replaceable so tests do not wait. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly timeoutMs?: number;
  /** How many times a request is tried again after a 429, or (when safe) after a network failure or a 5xx. */
  readonly maxRetries?: number;
}

type Retry = "safe" | "refused-only";
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const BACKOFF_BASE_MS = 1000;
const BACKOFF_CAP_MS = 30_000;

export class LinqProvider implements RampProvider {
  readonly name = "linq";
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly doFetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: LinqOptions) {
    if (options.apiKey.trim() === "") throw new Error("LINQ_API_KEY is empty");
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? LINQ_BASE_URL).replace(/\/+$/, "");
    this.doFetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 3;
  }

  // --- rates (display only) -------------------------------------------------------------------------------------------

  async offrampRate(): Promise<NgnRate> {
    const body = this.object(await this.request("GET", "/b2b/rate", { auth: false, retry: "safe" }), "rate");
    return { ngnPerUsd: this.decimal(body["rate"], "rate") };
  }

  /** `GET /onramprate`: NGN per USD, a bare JSON number (documented with the consumer flow, and used by the B2B onramp's `rate`). */
  async onrampRate(): Promise<NgnRate> {
    const body = await this.request("GET", "/onramprate", { auth: false, retry: "safe" });
    return { ngnPerUsd: this.decimal(body, "onramp rate") };
  }

  // --- off-ramp -------------------------------------------------------------------------------------------------------

  async verifyBank(input: { bankCode: string; accountNumber: string }): Promise<VerifiedBank> {
    if (!/^\d{10}$/.test(input.accountNumber)) throw new RampError("invalid", "a bank account number has 10 digits");
    if (input.bankCode.trim() === "") throw new RampError("invalid", "a bank code is needed");
    const body = this.object(await this.request("POST", "/b2b/verifybank", { body: { bankCode: input.bankCode, accountNumber: input.accountNumber }, retry: "safe" }), "bank");
    const accountName = this.text(body["accountName"], "account name");
    const bankName = this.text(body["bankName"], "bank name");
    // The answer must be about the account that was asked for.
    if (this.text(body["accountNumber"], "account number") !== input.accountNumber || this.text(body["bankCode"], "bank code") !== input.bankCode) {
      throw new RampError("unexpected", "Linq answered for a different account");
    }
    return verifiedBank({ bankCode: input.bankCode, bankName, accountNumber: input.accountNumber, accountName });
  }

  async createOfframp(request: OfframpRequest): Promise<OfframpOrder> {
    if (request.amountUnits <= 0n) throw new RampError("invalid", "the amount must be more than zero");
    if (request.idempotencyKey.trim() === "") throw new RampError("invalid", "an order needs an idempotency key");
    this.assertAccountAddress(request.refundAddress, "the refund address");
    let amount: number;
    try { amount = jsonNumberFor(request.amountUnits); } catch (e) { throw new RampError("invalid", e instanceof Error ? e.message : "bad amount"); }
    const body = this.object(
      await this.request("POST", "/b2b/offramp", {
        body: {
          amountStableCoin: amount, coin: "usdc", chain: "stellar",
          bankAccount: request.bank.accountNumber, bankCode: request.bank.bankCode, bankName: request.bank.bankName, accountName: request.bank.accountName,
          currency: "NGN", manualDeposit: true, refundAddress: request.refundAddress, customerRef: request.customerRef, idempotencyKey: request.idempotencyKey,
        },
        retry: "safe", // the idempotency key makes a repeat return the same order
      }),
      "offramp order",
    );
    // Funds sent to an address on the wrong chain or in the wrong asset cannot be recovered, so check all of it before returning it.
    if (body["chain"] !== "stellar") throw new RampError("unexpected", "Linq made the order on a chain other than Stellar");
    if (body["coinType"] !== `USDC:${MAINNET_USDC_ISSUER}`) throw new RampError("unexpected", "Linq asked for an asset other than Circle's USDC");
    const depositAddress = this.text(body["walletAddress"], "deposit address");
    this.assertAccountAddress(depositAddress, "the deposit address");
    const amountUnits = this.units(body["amountStableCoin"], "amount to send");
    if (amountUnits !== request.amountUnits) throw new RampError("unexpected", "Linq changed the amount to send");
    const rawStatus = this.text(body["status"], "status");
    const state = this.stateOf("offramp", rawStatus);
    return { id: this.text(body["id"], "order id"), depositAddress, amountUnits, amountNgn: this.decimal(body["amountNGN"], "payout"), rate: this.decimal(body["rate"], "locked rate"), rawStatus, state };
  }

  async offrampStatus(id: string): Promise<OrderStatus> {
    const body = this.object(await this.request("GET", `/b2b/status?id=${encodeURIComponent(id)}`, { retry: "safe" }), "order status");
    return this.statusOf("offramp", id, body, body["id"], "amountStableCoin", "amountNGN");
  }

  async trustline(address: string): Promise<Trustline> {
    try {
      const body = this.object(await this.request("GET", `/b2b/stellar/trustline?address=${encodeURIComponent(address)}`, { retry: "safe" }), "trustline");
      if (body["valid"] === false) return { valid: false, trustsUsdc: false };
      if (typeof body["trustsUSDC"] !== "boolean") throw new RampError("unexpected", "the trustline answer has no trustsUSDC");
      return { valid: body["valid"] === true, trustsUsdc: body["trustsUSDC"] };
    } catch (e) {
      // 400: not a Stellar address. 503: Horizon is down, so the answer is unknown, and the address must not be rejected for it.
      if (e instanceof RampError && e.status === 400) return { valid: false, trustsUsdc: false };
      if (e instanceof RampError && e.status === 503) return { valid: true, trustsUsdc: null };
      throw e;
    }
  }

  // --- customers and KYC ----------------------------------------------------------------------------------------------

  async provisionCustomer(details: CustomerDetails): Promise<Customer> {
    const body = this.object(
      await this.request("POST", "/b2b/customers", { body: { customerRef: details.customerRef, firstName: details.firstName, lastName: details.lastName, email: details.email, phone: details.phone }, retry: "safe" }), // "calling this again ... is safe"
      "customer",
    );
    return this.customer(body, details.customerRef);
  }

  async submitKyc(input: { customerRef: string; nin: string }): Promise<Customer> {
    // One attempt only after a failure the request may have reached (the NIN is not sent twice on a guess); a 429 was a refusal, so that is retried.
    const body = this.object(await this.request("POST", "/b2b/customers/kyc", { body: { customerRef: input.customerRef, nin: input.nin }, retry: "refused-only" }), "kyc");
    return this.customer(body, input.customerRef);
  }

  // --- on-ramp --------------------------------------------------------------------------------------------------------

  async createOnramp(request: OnrampRequest): Promise<OnrampOrder> {
    if (request.amountUnits <= 0n) throw new RampError("invalid", "the amount must be more than zero");
    this.assertAccountAddress(request.walletAddress, "the delivery address");
    let amount: number;
    let rate: number;
    try {
      amount = jsonNumberFor(request.amountUnits);
      rate = Number(plainDecimal(request.rate, "rate"));
    } catch (e) { throw new RampError("invalid", e instanceof Error ? e.message : "bad amount"); }
    if (!(rate > 0)) throw new RampError("invalid", "the rate must be more than zero");
    // The reference documents no idempotency key for this call, so it is retried only after a 429 (refused), never after a doubt.
    const body = this.object(
      await this.request("POST", "/b2b/onramp", { body: { customerRef: request.customerRef, amountStableCoin: amount, currency: "NGN", walletAddress: request.walletAddress, rate, coin: { stellar: true } }, retry: "refused-only" }),
      "onramp order",
    );
    const amountUnits = this.units(body["amountStableCoin"], "amount to receive");
    if (amountUnits !== request.amountUnits) throw new RampError("unexpected", "Linq changed the amount to receive");
    const rawStatus = this.text(body["status"], "status");
    const expiresAt = Date.parse(this.text(body["expiresAt"], "expiry"));
    if (!Number.isFinite(expiresAt)) throw new RampError("unexpected", "the expiry is not a date");
    return {
      id: this.text(body["orderId"], "order id"), accountNumber: this.text(body["accountNumber"], "account number"), bankName: this.text(body["bankName"], "bank name"),
      accountName: this.text(body["accountName"], "account name"), amountNgn: this.decimal(body["amountNgn"], "naira to pay"), amountUnits, fee: this.decimal(body["fee"], "fee"),
      expiresAt: Math.floor(expiresAt / 1000), rawStatus, state: this.stateOf("onramp", rawStatus),
    };
  }

  async onrampStatus(customerRef: string, id: string): Promise<OrderStatus> {
    const body = this.object(
      await this.request("GET", `/b2b/onramp/status?customerRef=${encodeURIComponent(customerRef)}&orderId=${encodeURIComponent(id)}`, { retry: "safe" }),
      "onramp status",
    );
    return this.statusOf("onramp", id, body, body["orderId"], "amount", "amountNgn");
  }

  // --- the wire -------------------------------------------------------------------------------------------------------

  private async request(method: "GET" | "POST", path: string, options: { body?: Json; auth?: boolean; retry: Retry }): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (options.auth !== false) headers["X-API-Key"] = this.apiKey;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.doFetch(`${this.baseUrl}${path}`, {
          method, headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }), signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        if (options.retry === "safe" && attempt < this.maxRetries) { await this.sleep(backoff(attempt)); continue; }
        throw new RampError("unavailable", "Linq could not be reached", { maybeDelivered: method === "POST" });
      }
      if (response.status === 429) {
        if (attempt < this.maxRetries) { await this.sleep(backoff(attempt)); continue; } // a refusal: nothing was done, so any call is safe to repeat
        throw new RampError("rate_limited", "Linq's rate limit (10 orders a minute) is in the way", { status: 429 });
      }
      if (response.status >= 500) {
        if (options.retry === "safe" && attempt < this.maxRetries) { await this.sleep(backoff(attempt)); continue; }
        throw new RampError("unavailable", `Linq answered ${response.status}`, { status: response.status, maybeDelivered: method === "POST" });
      }
      const payload: unknown = await response.json().catch(() => undefined);
      if (response.ok) {
        if (payload === undefined) throw new RampError("unexpected", "Linq's answer is not JSON", { status: response.status });
        return payload;
      }
      throw failureFor(response.status, payload);
    }
  }

  private object(value: unknown, what: string): Json {
    if (!isObject(value)) throw new RampError("unexpected", `Linq's ${what} answer is not an object`);
    return value;
  }
  private text(value: unknown, what: string): string {
    if (typeof value !== "string" || value === "") throw new RampError("unexpected", `Linq's ${what} is missing`);
    return value;
  }
  private decimal(value: unknown, what: string): string {
    try { return plainDecimal(value, what); } catch (e) { throw new RampError("unexpected", e instanceof AmountError ? e.message : `Linq's ${what} is not usable`); }
  }
  private units(value: unknown, what: string): bigint {
    try { return unitsFrom(value, what); } catch (e) { throw new RampError("unexpected", e instanceof Error ? e.message : `Linq's ${what} is not usable`); }
  }
  private stateOf(direction: Direction, raw: string) {
    const state = mapStatus(direction, raw);
    if (state === null) throw new RampError("unexpected", `Linq's status "${raw.slice(0, 60)}" is not one the reference lists`);
    return state;
  }
  private assertAccountAddress(address: string, what: string): void {
    if (!StrKey.isValidEd25519PublicKey(address)) throw new RampError("invalid", `${what} must be a classic Stellar account address (G...)`);
  }
  private customer(body: Json, expectedRef: string): Customer {
    if (body["customerRef"] !== expectedRef) throw new RampError("unexpected", "Linq answered for a different customer");
    if (typeof body["verified"] !== "boolean") throw new RampError("unexpected", "Linq's customer answer has no verified flag");
    return { customerRef: expectedRef, verified: body["verified"] };
  }
  private statusOf(direction: Direction, id: string, body: Json, answeredId: unknown, unitsField: string, ngnField: string): OrderStatus {
    if (answeredId !== id) throw new RampError("unexpected", "Linq answered for a different order");
    const rawStatus = this.text(body["status"], "status");
    return {
      id, rawStatus, state: mapStatus(direction, rawStatus),
      amountUnits: body[unitsField] === undefined ? null : this.units(body[unitsField], "amount"),
      amountNgn: body[ngnField] === undefined ? null : this.decimal(body[ngnField], "naira amount"),
    };
  }
}

const backoff = (attempt: number): number => Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);

/** An answer Linq gave with a status that is not a success, as an error. The message is Linq's own sentence, shortened (never the key). */
function failureFor(status: number, payload: unknown): RampError {
  const said = isObject(payload) && typeof payload["message"] === "string" ? payload["message"].slice(0, 200) : `Linq answered ${status}`;
  const code = isObject(payload) && typeof payload["code"] === "string" ? ` (${payload["code"].slice(0, 40)})` : "";
  const options = { status };
  if (status === 401) return new RampError("unauthorized", "Linq did not accept the API key", options);
  if (status === 403) return new RampError("inactive", "the Linq account is not active", options);
  if (status === 404) return new RampError("not_found", `${said}${code}`, options);
  return new RampError("invalid", `${said}${code}`, options);
}
