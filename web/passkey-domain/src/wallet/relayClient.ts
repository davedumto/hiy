/** The relay, as the web app calls it. `fetch` is passed in so tests can answer without a network. */
import type { SignedFields } from "../../../../shared/core/src/index.ts";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; json(): Promise<unknown> }>;

/** A relay refusal, or `network_error` with status 0 when the relay could not be reached at all. */
export class RelayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = "RelayError";
  }
}

export interface WalletDescriptor {
  address: string;
  credentialId: string;
  publicKey: string;
}

export interface BalanceReading {
  address: string;
  /** Base units (7 decimals). */
  balance: bigint;
  /** When the relay read it, ms since 1970. */
  readAt: number;
}

export interface RelayClient {
  predict(credentialId: string, publicKey: string): Promise<string>;
  deploy(credentialId: string, publicKey: string, idempotencyKey: string): Promise<{ address: string; txHash: string | null }>;
  /** The wallet of a passkey, or null when the relay knows none (404). */
  byCredential(credentialId: string): Promise<WalletDescriptor | null>;
  tagOf(address: string): Promise<string | null>;
  reserveTag(tag: string, fields: SignedFields): Promise<{ tag: string; address: string }>;
  balance(address: string): Promise<BalanceReading>;
  /** Test money, once per wallet, on the test network. */
  faucet(account: string): Promise<{ amount: bigint; txHash: string }>;
}

const READ_TIMEOUT_MS = 15_000;
/** A deploy waits for the network to confirm. */
const DEPLOY_TIMEOUT_MS = 60_000;

export interface CallOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/** The one place the web app speaks HTTP to the relay: JSON in, JSON out, relay refusals as `RelayError`. */
export interface Caller {
  (method: "GET" | "POST" | "DELETE", path: string, body?: unknown, options?: CallOptions): Promise<unknown>;
}

export function createCaller(baseUrl: string, fetchImpl: FetchLike = (url, init) => fetch(url, init)): Caller {
  const base = baseUrl.replace(/\/+$/, "");
  return async function call(method, path, body, options = {}) {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method,
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...options.headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? READ_TIMEOUT_MS),
      });
    } catch {
      throw new RelayError(0, "network_error", "the relay could not be reached");
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    if (response.ok) return payload;
    throw refusal(response.status, response.headers.get("retry-after"), payload);
  };
}

/** A non-OK relay answer as a `RelayError`. */
export function refusal(status: number, retryAfter: string | null, payload: unknown): RelayError {
  const error = (payload as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  const retry = Number(retryAfter);
  return new RelayError(
    status,
    typeof error?.code === "string" ? error.code : "unknown",
    typeof error?.message === "string" ? error.message : `the relay answered ${status}`,
    Number.isFinite(retry) && retry > 0 ? retry : undefined,
  );
}

export function createRelayClient(baseUrl: string, fetchImpl: FetchLike = (url, init) => fetch(url, init)): RelayClient {
  const caller = createCaller(baseUrl, fetchImpl);
  const call = (method: "GET" | "POST", path: string, body?: unknown, timeoutMs = READ_TIMEOUT_MS): Promise<unknown> => caller(method, path, body, { timeoutMs });

  const text = (v: unknown, what: string): string => {
    if (typeof v !== "string" || v === "") throw new RelayError(0, "bad_answer", `the relay's ${what} was not text`);
    return v;
  };

  return {
    async predict(credentialId, publicKey) {
      const r = (await call("POST", "/v1/accounts/predict", { credentialId, publicKey })) as { address?: unknown };
      return text(r?.address, "address");
    },
    async deploy(credentialId, publicKey, idempotencyKey) {
      const r = (await call("POST", "/v1/accounts/deploy", { credentialId, publicKey, idempotencyKey }, DEPLOY_TIMEOUT_MS)) as { address?: unknown; txHash?: unknown };
      return { address: text(r?.address, "address"), txHash: typeof r.txHash === "string" ? r.txHash : null };
    },
    async byCredential(credentialId) {
      try {
        const r = (await call("GET", `/v1/accounts/by-credential/${encodeURIComponent(credentialId)}`)) as Partial<WalletDescriptor>;
        return { address: text(r?.address, "address"), credentialId: text(r.credentialId, "credential id"), publicKey: text(r.publicKey, "public key") };
      } catch (e) {
        if (e instanceof RelayError && e.status === 404) return null;
        throw e;
      }
    },
    async tagOf(address) {
      const r = (await call("GET", `/v1/tags?address=${encodeURIComponent(address)}`)) as { tag?: unknown };
      return typeof r?.tag === "string" ? r.tag : null;
    },
    async reserveTag(tag, fields) {
      const r = (await call("POST", "/v1/tags/reserve", { tag, ...fields })) as { tag?: unknown; address?: unknown };
      return { tag: text(r?.tag, "tag"), address: text(r.address, "address") };
    },
    async balance(address) {
      const r = (await call("GET", `/v1/accounts/${encodeURIComponent(address)}/balance`)) as { balance?: unknown; readAt?: unknown };
      const balance = text(r?.balance, "balance");
      if (!/^[0-9]{1,30}$/.test(balance) || typeof r.readAt !== "number") throw new RelayError(0, "bad_answer", "the relay's balance was malformed");
      return { address, balance: BigInt(balance), readAt: r.readAt };
    },
    async faucet(account) {
      const r = (await call("POST", "/v1/faucet", { account }, DEPLOY_TIMEOUT_MS)) as { amount?: unknown; txHash?: unknown };
      const amount = text(r?.amount, "amount");
      if (!/^[0-9]{1,30}$/.test(amount)) throw new RelayError(0, "bad_answer", "the relay's test money amount was malformed");
      return { amount: BigInt(amount), txHash: text(r.txHash, "transaction") };
    },
  };
}
