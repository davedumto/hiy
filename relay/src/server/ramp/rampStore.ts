/** Ramp orders and the hops of their money (D-124, D-125). Amounts are stored as text, like every amount in this database. */
import type Database from "better-sqlite3";
import type { Direction, RampState } from "./states.js";

export interface RampOrderRow {
  readonly id: string;
  readonly direction: Direction;
  readonly provider: string;
  /** The Hiy wallet (C...) the order is for. */
  readonly account: string;
  readonly state: RampState;
  readonly rawStatus: string;
  readonly amountUnits: bigint;
  readonly amountNgn: string | null;
  readonly providerOrderId: string | null;
  /** The idempotencyKey sent to the partner: new for every order, kept so a retry of this order reuses it. */
  readonly providerKey: string;
  /** The app's own idempotency key for starting the order. */
  readonly clientKey: string;
  readonly customerRef: string;
  /** Off-ramp: the partner's deposit address, where the inbox pays. */
  readonly depositAddress: string | null;
  /** A masked label only (bank name and the last four digits). */
  readonly bankLabel: string | null;
  readonly expiresAt: number | null;
  /** Off-ramp: the inbox paying the partner's deposit address: null, "sending", "sent". */
  readonly depositState: string | null;
  /** The hop from the inbox back to the wallet: null, "sending", "sent". "sending" with no hash is never retried by itself. */
  readonly forwardState: string | null;
  /** Why a person has to look at this order. */
  readonly alert: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface RampHopRow {
  readonly id: number;
  readonly orderId: string;
  readonly hop: string;
  readonly txHash: string | null;
  readonly amountUnits: bigint | null;
  readonly at: number;
  readonly detail: string | null;
}

interface OrderSql {
  id: string; direction: Direction; provider: string; account: string; state: RampState; raw_status: string; amount_units: string; amount_ngn: string | null;
  provider_order_id: string | null; provider_key: string; client_key: string; customer_ref: string; deposit_address: string | null; bank_label: string | null;
  expires_at: number | null; deposit_state: string | null; forward_state: string | null; alert: string | null; created_at: number; updated_at: number;
}

const order = (r: OrderSql): RampOrderRow => ({
  id: r.id, direction: r.direction, provider: r.provider, account: r.account, state: r.state, rawStatus: r.raw_status, amountUnits: BigInt(r.amount_units), amountNgn: r.amount_ngn,
  providerOrderId: r.provider_order_id, providerKey: r.provider_key, clientKey: r.client_key, customerRef: r.customer_ref, depositAddress: r.deposit_address,
  bankLabel: r.bank_label, expiresAt: r.expires_at, depositState: r.deposit_state, forwardState: r.forward_state, alert: r.alert, createdAt: r.created_at, updatedAt: r.updated_at,
});

export type NewRampOrder = Pick<RampOrderRow, "id" | "direction" | "provider" | "account" | "amountUnits" | "providerKey" | "clientKey" | "customerRef"> &
  Partial<Pick<RampOrderRow, "bankLabel" | "state">>;

export class RampStore {
  constructor(private readonly db: Database.Database) {}

  insert(o: NewRampOrder, now: number): RampOrderRow {
    this.db
      .prepare(
        `INSERT INTO ramp_orders (id, direction, provider, account, state, amount_units, provider_key, client_key, customer_ref, bank_label, created_at, updated_at)
         VALUES (@id, @direction, @provider, @account, @state, @amount, @providerKey, @clientKey, @customerRef, @bankLabel, @now, @now)`,
      )
      .run({ id: o.id, direction: o.direction, provider: o.provider, account: o.account, state: o.state ?? "awaiting", amount: o.amountUnits.toString(), providerKey: o.providerKey, clientKey: o.clientKey, customerRef: o.customerRef, bankLabel: o.bankLabel ?? null, now });
    return this.get(o.id)!;
  }

  get(id: string): RampOrderRow | undefined {
    const r = this.db.prepare("SELECT * FROM ramp_orders WHERE id = ?").get(id) as OrderSql | undefined;
    return r === undefined ? undefined : order(r);
  }

  byClientKey(account: string, clientKey: string): RampOrderRow | undefined {
    const r = this.db.prepare("SELECT * FROM ramp_orders WHERE account = @account AND client_key = @clientKey").get({ account, clientKey }) as OrderSql | undefined;
    return r === undefined ? undefined : order(r);
  }

  byProviderOrder(provider: string, providerOrderId: string): RampOrderRow | undefined {
    const r = this.db.prepare("SELECT * FROM ramp_orders WHERE provider = @provider AND provider_order_id = @providerOrderId").get({ provider, providerOrderId }) as OrderSql | undefined;
    return r === undefined ? undefined : order(r);
  }

  /** Orders that are not in one of these final states, oldest first. */
  inStates(states: readonly RampState[]): RampOrderRow[] {
    if (states.length === 0) return [];
    const marks = states.map(() => "?").join(", ");
    return (this.db.prepare(`SELECT * FROM ramp_orders WHERE state IN (${marks}) ORDER BY created_at, id`).all(...states) as OrderSql[]).map(order);
  }

  /** The columns that may change, by name; unknown names are refused. */
  update(id: string, changes: Partial<{ state: RampState; rawStatus: string; amountNgn: string | null; providerOrderId: string; depositAddress: string; expiresAt: number; depositState: string | null; forwardState: string | null; alert: string | null }>, now: number): void {
    const columns: Record<string, string> = { state: "state", rawStatus: "raw_status", amountNgn: "amount_ngn", providerOrderId: "provider_order_id", depositAddress: "deposit_address", expiresAt: "expires_at", depositState: "deposit_state", forwardState: "forward_state", alert: "alert" };
    const sets: string[] = [];
    const params: Record<string, unknown> = { id, now };
    for (const [name, value] of Object.entries(changes)) {
      const column = columns[name];
      if (column === undefined) throw new Error(`unknown ramp order column ${name}`);
      sets.push(`${column} = @${name}`);
      params[name] = value;
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE ramp_orders SET ${sets.join(", ")}, updated_at = @now WHERE id = @id`).run(params);
  }

  /** Moves a "forward_state" or "deposit_state" from `from` to `to` only if it is still `from`: one caller wins. */
  claim(id: string, column: "forward_state" | "deposit_state", from: string | null, to: string, now: number): boolean {
    const where = from === null ? `${column} IS NULL` : `${column} = @from`;
    const result = this.db.prepare(`UPDATE ramp_orders SET ${column} = @to, updated_at = @now WHERE id = @id AND ${where}`).run({ id, from, to, now });
    return result.changes === 1;
  }

  /** Removes an order that never reached the partner: no partner order and no hops. Anything else is kept. */
  deleteUnstarted(id: string): void {
    this.db.prepare("DELETE FROM ramp_orders WHERE id = @id AND provider_order_id IS NULL AND NOT EXISTS (SELECT 1 FROM ramp_hops WHERE order_id = @id)").run({ id });
  }

  addHop(orderId: string, hop: string, at: number, fields: { txHash?: string; amountUnits?: bigint; detail?: string } = {}): void {
    this.db
      .prepare("INSERT INTO ramp_hops (order_id, hop, tx_hash, amount_units, at, detail) VALUES (@orderId, @hop, @txHash, @amount, @at, @detail)")
      .run({ orderId, hop, txHash: fields.txHash ?? null, amount: fields.amountUnits?.toString() ?? null, at, detail: fields.detail ?? null });
  }

  hops(orderId: string): RampHopRow[] {
    const rows = this.db.prepare("SELECT * FROM ramp_hops WHERE order_id = ? ORDER BY id").all(orderId) as Array<{ id: number; order_id: string; hop: string; tx_hash: string | null; amount_units: string | null; at: number; detail: string | null }>;
    return rows.map((r) => ({ id: r.id, orderId: r.order_id, hop: r.hop, txHash: r.tx_hash, amountUnits: r.amount_units === null ? null : BigInt(r.amount_units), at: r.at, detail: r.detail }));
  }

  /** What a wallet has started in the last `windowSeconds`, for the daily cap: orders that did not end in an expiry or a failure. */
  startedSince(account: string, since: number): bigint {
    const rows = this.db
      .prepare("SELECT amount_units FROM ramp_orders WHERE account = @account AND created_at >= @since AND state NOT IN ('expired')")
      .all({ account, since }) as Array<{ amount_units: string }>;
    return rows.reduce((sum, r) => sum + BigInt(r.amount_units), 0n);
  }

  /** The time the inbox first held money without it being sent on, or null when it holds none. */
  nonzeroSince(): number | null {
    const r = this.db.prepare("SELECT nonzero_since FROM ramp_inbox_watch WHERE id = 1").get() as { nonzero_since: number | null } | undefined;
    return r?.nonzero_since ?? null;
  }

  setNonzeroSince(at: number | null): void {
    this.db.prepare("INSERT INTO ramp_inbox_watch (id, nonzero_since) VALUES (1, @at) ON CONFLICT (id) DO UPDATE SET nonzero_since = @at").run({ at });
  }
}
