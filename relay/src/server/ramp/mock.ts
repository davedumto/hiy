/**
 * The mock partner (D-069): what testnet shows as "Test mode". It keeps orders in memory, answers like Linq does (the same statuses,
 * the same shapes), and moves no money. A test or a script moves an order along with `setStatus`. Replaying a call with the same
 * idempotency key returns the same order, as Linq's off-ramp does.
 */
import { plainDecimal } from "./amounts.js";
import {
  RampError, verifiedBank,
  type Customer, type CustomerDetails, type NgnRate, type OfframpOrder, type OfframpRequest, type OnrampOrder, type OnrampRequest,
  type OrderStatus, type RampProvider, type Trustline, type VerifiedBank,
} from "./provider.js";
import { mapStatus } from "./states.js";

export interface MockOptions {
  /** Where an off-ramp's deposit goes (a G address). */
  readonly depositAddress: string;
  readonly now?: () => number;
  /** Naira per dollar. */
  readonly rate?: string;
}

interface Stored { kind: "offramp" | "onramp"; id: string; customerRef: string; rawStatus: string; amountUnits: bigint; amountNgn: string; request: OfframpRequest | OnrampRequest }

export class MockRampProvider implements RampProvider {
  readonly name = "mock";
  private readonly orders = new Map<string, Stored>();
  private readonly byKey = new Map<string, string>();
  private readonly customers = new Map<string, boolean>();
  private n = 0;
  readonly calls: string[] = [];
  /** Accounts the mock says have no USDC trustline. */
  readonly noTrustline = new Set<string>();

  constructor(private readonly options: MockOptions) {}

  private get rate(): string { return this.options.rate ?? "1500"; }
  private ngn(units: bigint): string {
    const kobo = (units * BigInt(Math.round(Number(this.rate) * 100))) / 10_000_000n;
    return `${kobo / 100n}.${(kobo % 100n).toString().padStart(2, "0")}`;
  }

  async offrampRate(): Promise<NgnRate> { this.calls.push("offrampRate"); return { ngnPerUsd: this.rate }; }
  async onrampRate(): Promise<NgnRate> { this.calls.push("onrampRate"); return { ngnPerUsd: plainDecimal(Number(this.rate) + 50, "rate") }; }

  async verifyBank(input: { bankCode: string; accountNumber: string }): Promise<VerifiedBank> {
    this.calls.push("verifyBank");
    if (!/^\d{10}$/.test(input.accountNumber)) throw new RampError("invalid", "a bank account number has 10 digits");
    return verifiedBank({ bankCode: input.bankCode, bankName: "Test Bank", accountNumber: input.accountNumber, accountName: "Test Account" });
  }

  async createOfframp(request: OfframpRequest): Promise<OfframpOrder> {
    this.calls.push("createOfframp");
    const known = this.byKey.get(request.idempotencyKey);
    const stored = known === undefined ? this.make("offramp", request.customerRef, request.amountUnits, request) : this.orders.get(known)!;
    if (known === undefined) this.byKey.set(request.idempotencyKey, stored.id);
    return { id: stored.id, depositAddress: this.options.depositAddress, amountUnits: stored.amountUnits, amountNgn: stored.amountNgn, rate: this.rate, rawStatus: stored.rawStatus, state: mapStatus("offramp", stored.rawStatus)! };
  }

  async offrampStatus(id: string): Promise<OrderStatus> { this.calls.push("offrampStatus"); return this.status("offramp", id); }

  async trustline(address: string): Promise<Trustline> {
    this.calls.push("trustline");
    return { valid: true, trustsUsdc: !this.noTrustline.has(address) };
  }

  async provisionCustomer(details: CustomerDetails): Promise<Customer> {
    this.calls.push("provisionCustomer");
    if (!this.customers.has(details.customerRef)) this.customers.set(details.customerRef, false);
    return { customerRef: details.customerRef, verified: this.customers.get(details.customerRef)! };
  }

  async submitKyc(input: { customerRef: string; nin: string }): Promise<Customer> {
    this.calls.push("submitKyc");
    this.customers.set(input.customerRef, true);
    return { customerRef: input.customerRef, verified: true };
  }

  async createOnramp(request: OnrampRequest): Promise<OnrampOrder> {
    this.calls.push("createOnramp");
    const stored = this.make("onramp", request.customerRef, request.amountUnits, request);
    stored.rawStatus = "awaiting payment";
    return {
      id: stored.id, accountNumber: "9876543210", bankName: "Test Bank", accountName: "Test Onramp", amountNgn: stored.amountNgn, amountUnits: stored.amountUnits, fee: "50",
      expiresAt: Math.floor((this.options.now?.() ?? Date.now()) / 1000) + 3600, rawStatus: stored.rawStatus, state: "awaiting",
    };
  }

  async onrampStatus(customerRef: string, id: string): Promise<OrderStatus> {
    this.calls.push("onrampStatus");
    const stored = this.orders.get(id);
    if (stored === undefined || stored.customerRef !== customerRef) throw new RampError("not_found", "no such order", { status: 404 });
    return this.status("onramp", id);
  }

  /** Moves a mock order to a status text (any of Linq's). */
  setStatus(id: string, rawStatus: string): void {
    const stored = this.orders.get(id);
    if (stored === undefined) throw new Error(`no mock order ${id}`);
    stored.rawStatus = rawStatus;
  }

  private make(kind: "offramp" | "onramp", customerRef: string, amountUnits: bigint, request: OfframpRequest | OnrampRequest): Stored {
    const id = `mock-${kind}-${++this.n}`;
    const stored: Stored = { kind, id, customerRef, rawStatus: kind === "offramp" ? "initiated" : "initiated", amountUnits, amountNgn: this.ngn(amountUnits), request };
    this.orders.set(id, stored);
    return stored;
  }

  private status(kind: "offramp" | "onramp", id: string): OrderStatus {
    const stored = this.orders.get(id);
    if (stored === undefined || stored.kind !== kind) throw new RampError("not_found", "no such order", { status: 404 });
    return { id, rawStatus: stored.rawStatus, state: mapStatus(kind, stored.rawStatus), amountUnits: stored.amountUnits, amountNgn: stored.amountNgn };
  }
}
