/**
 * What the signed-in web app asks the relay: hiys, asks, voice notes, hiyves and bills (relay v1, D-063, D-077 to D-091).
 * Everything that needs the person carries a session token (one passkey signature opens a day, D-077).
 * Money amounts are base-unit text from the relay and `bigint` here; never a float.
 */
import type { SignedFields } from "../../../../shared/core/src/index.ts";
import { RelayError, createCaller, refusal, type Caller, type FetchLike } from "./relayClient.ts";

export interface Session {
  token: string;
  /** Seconds since 1970. */
  expiresAt: number;
}

export interface PreparedHiy {
  preparedId: string;
  authEntryXdr: string;
  latestLedger: number;
  networkPassphrase: string;
}

export interface HiyRequest {
  from: string;
  to: string;
  amount: bigint;
  idempotencyKey: string;
  reason?: string;
  askId?: string;
  voiceId?: string;
  billId?: string;
}

export interface DirectHiy {
  preparedId: string;
  from: string;
  to: string;
  amount: bigint;
  reason: string;
  state: "pending" | "success";
  txHash: string | null;
  /** Milliseconds since 1970 (hiys only; asks, bills and hiyves are in seconds). */
  createdAt: number;
  askId: string | null;
  voice: { id: string; durationMs: number } | null;
}

export type AskState = "open" | "paid" | "declined" | "cancelled";

export interface Ask {
  id: string;
  asker: string;
  payer: string;
  amount: bigint;
  reason: string;
  state: AskState;
  createdAt: number;
  updatedAt: number;
  paidTxHash: string | null;
}

export interface Hiyve {
  id: string;
  name: string;
  creator: string;
  createdAt: number;
  members: Array<{ address: string; joinedAt: number }>;
}

export interface Share {
  address: string;
  amount: bigint;
  state: "unpaid" | "paid";
  paidTxHash: string | null;
}

export interface Bill {
  id: string;
  hiyveId: string;
  creator: string;
  title: string;
  total: bigint;
  state: "open" | "settled";
  createdAt: number;
  settledAt: number | null;
  shares: Share[];
}

export interface VoiceUpload {
  id: string;
  durationMs: number;
  size: number;
}

export interface SocialClient {
  tagAddress(tag: string): Promise<string | null>;
  openSession(fields: SignedFields): Promise<Session>;
  closeSession(token: string): Promise<void>;
  prepareHiy(request: HiyRequest): Promise<PreparedHiy>;
  submitHiy(preparedId: string, signedAuthEntryXdr: string, signatureExpirationLedger: number): Promise<{ txHash: string; status: "success" | "pending" }>;
  hiys(account: string): Promise<DirectHiy[]>;
  createAsk(token: string, request: { to: string; amount: bigint; reason?: string; idempotencyKey: string }): Promise<Ask>;
  asks(token: string, since?: number): Promise<Ask[]>;
  cancelAsk(token: string, id: string): Promise<Ask>;
  declineAsk(token: string, id: string): Promise<Ask>;
  uploadVoice(token: string, to: string, audio: Uint8Array): Promise<VoiceUpload>;
  downloadVoice(token: string, id: string): Promise<Uint8Array>;
  /** The picture a person shares with people they have dealt with, as JPEG bytes; null when they share none (or you have not dealt with them). */
  downloadAvatar(token: string, address: string): Promise<Uint8Array | null>;
  /** Shares this account's picture (a JPEG of at most 64 KB and 512 by 512). */
  uploadAvatar(token: string, jpeg: Uint8Array): Promise<void>;
  /** Stops sharing: the relay deletes the picture. */
  deleteAvatar(token: string): Promise<void>;
  createHiyve(token: string, request: { name?: string; members: string[]; idempotencyKey: string }): Promise<Hiyve>;
  hiyves(token: string): Promise<Hiyve[]>;
  hiyve(token: string, id: string): Promise<Hiyve>;
  createBill(token: string, hiyveId: string, request: { title: string; total: bigint; idempotencyKey: string; owing?: string[]; includeMe?: boolean }): Promise<Bill>;
  bills(token: string, hiyveId: string): Promise<Bill[]>;
}

// --- reading answers: a malformed answer is an error, never a guess -----------------------------------------------

function bad(what: string): never {
  throw new RelayError(0, "bad_answer", `the relay's ${what} was malformed`);
}
type Obj = Record<string, unknown>;
const obj = (v: unknown, what: string): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : bad(what));
const str = (v: unknown, what: string): string => (typeof v === "string" ? v : bad(what));
const int = (v: unknown, what: string): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : bad(what));
const units = (v: unknown, what: string): bigint => (typeof v === "string" && /^[0-9]{1,30}$/.test(v) ? BigInt(v) : bad(what));
const maybeHash = (v: unknown, what: string): string | null => (v === null ? null : str(v, what));
const list = (v: unknown, what: string): unknown[] => (Array.isArray(v) ? v : bad(what));

export function readHiy(v: unknown): DirectHiy {
  const o = obj(v, "hiy");
  const voice = o["voice"] === null || o["voice"] === undefined ? null : obj(o["voice"], "voice");
  const state = o["state"];
  if (state !== "pending" && state !== "success") bad("hiy state");
  return {
    preparedId: str(o["preparedId"], "hiy id"), from: str(o["from"], "hiy sender"), to: str(o["to"], "hiy receiver"), amount: units(o["amount"], "hiy amount"),
    reason: typeof o["reason"] === "string" ? o["reason"] : "", state, txHash: maybeHash(o["txHash"] ?? null, "hiy hash"), createdAt: int(o["createdAt"], "hiy time"),
    askId: o["askId"] === null || o["askId"] === undefined ? null : str(o["askId"], "hiy ask"),
    voice: voice === null ? null : { id: str(voice["id"], "voice id"), durationMs: int(voice["durationMs"], "voice length") },
  };
}

export function readAsk(v: unknown): Ask {
  const o = obj(v, "ask");
  const state = o["state"];
  if (state !== "open" && state !== "paid" && state !== "declined" && state !== "cancelled") bad("ask state");
  return {
    id: str(o["id"], "ask id"), asker: str(o["asker"], "asker"), payer: str(o["payer"], "payer"), amount: units(o["amount"], "ask amount"),
    reason: typeof o["reason"] === "string" ? o["reason"] : "", state, createdAt: int(o["createdAt"], "ask time"), updatedAt: int(o["updatedAt"], "ask update"),
    paidTxHash: maybeHash(o["paidTxHash"] ?? null, "ask hash"),
  };
}

export function readHiyve(v: unknown): Hiyve {
  const o = obj(v, "hiyve");
  return {
    id: str(o["id"], "hiyve id"), name: typeof o["name"] === "string" ? o["name"] : "", creator: str(o["creator"], "hiyve creator"), createdAt: int(o["createdAt"], "hiyve time"),
    members: list(o["members"], "hiyve members").map((m) => { const mo = obj(m, "member"); return { address: str(mo["address"], "member"), joinedAt: int(mo["joinedAt"], "member time") }; }),
  };
}

export function readBill(v: unknown): Bill {
  const o = obj(v, "bill");
  const state = o["state"];
  if (state !== "open" && state !== "settled") bad("bill state");
  return {
    id: str(o["id"], "bill id"), hiyveId: str(o["hiyveId"], "bill hiyve"), creator: str(o["creator"], "bill creator"), title: str(o["title"], "bill title"),
    total: units(o["total"], "bill total"), state, createdAt: int(o["createdAt"], "bill time"), settledAt: o["settledAt"] === null || o["settledAt"] === undefined ? null : int(o["settledAt"], "bill settled"),
    shares: list(o["shares"], "bill shares").map((s) => {
      const so = obj(s, "share");
      const ss = so["state"];
      if (ss !== "unpaid" && ss !== "paid") bad("share state");
      return { address: str(so["address"], "share address"), amount: units(so["amount"], "share amount"), state: ss, paidTxHash: maybeHash(so["paidTxHash"] ?? null, "share hash") };
    }),
  };
}

// --- the client -----------------------------------------------------------------------------------------------------

const SUBMIT_TIMEOUT_MS = 60_000;
const VOICE_TIMEOUT_MS = 30_000;
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/** `binaryFetch` is the browser's `fetch`, used only for voice notes (the JSON helper cannot carry audio). */
export function createSocialClient(baseUrl: string, fetchImpl: FetchLike = (url, init) => fetch(url, init), binaryFetch: typeof fetch = (...a) => fetch(...a)): SocialClient {
  const call: Caller = createCaller(baseUrl, fetchImpl);
  const base = baseUrl.replace(/\/+$/, "");
  const path = (...parts: string[]): string => parts.map(encodeURIComponent).join("/");

  return {
    async tagAddress(tag) {
      try {
        const r = obj(await call("GET", `/v1/tags/${encodeURIComponent(tag)}`), "tag");
        return str(r["address"], "tag address");
      } catch (e) {
        if (e instanceof RelayError && e.status === 404) return null;
        throw e;
      }
    },
    async openSession(fields) {
      const r = obj(await call("POST", "/v1/session", fields), "session");
      const token = str(r["token"], "session token");
      if (!/^[0-9a-f]{64}$/.test(token)) bad("session token");
      return { token, expiresAt: int(r["expiresAt"], "session end") };
    },
    async closeSession(token) {
      await call("DELETE", "/v1/session", undefined, { headers: bearer(token) });
    },
    async prepareHiy(request) {
      const body = { ...request, amount: request.amount.toString() };
      const r = obj(await call("POST", "/v1/hiys/prepare", body), "prepared hiy");
      return { preparedId: str(r["preparedId"], "prepared id"), authEntryXdr: str(r["authEntryXdr"], "entry"), latestLedger: int(r["latestLedger"], "ledger"), networkPassphrase: str(r["networkPassphrase"], "network") };
    },
    async submitHiy(preparedId, signedAuthEntryXdr, signatureExpirationLedger) {
      const r = obj(await call("POST", "/v1/hiys/submit", { preparedId, signedAuthEntryXdr, signatureExpirationLedger }, { timeoutMs: SUBMIT_TIMEOUT_MS }), "submit answer");
      const status = r["status"];
      if (status !== "success" && status !== "pending") bad("submit status");
      return { txHash: str(r["txHash"], "hash"), status };
    },
    async hiys(account) {
      const r = obj(await call("GET", `/v1/hiys?account=${encodeURIComponent(account)}`), "hiys");
      return list(r["hiys"], "hiys").map(readHiy);
    },
    async createAsk(token, request) {
      return readAsk(await call("POST", "/v1/asks", { ...request, amount: request.amount.toString() }, { headers: bearer(token) }));
    },
    async asks(token, since = 0) {
      const r = obj(await call("GET", `/v1/asks?since=${Math.max(0, Math.floor(since))}`, undefined, { headers: bearer(token) }), "asks");
      return list(r["asks"], "asks").map(readAsk);
    },
    async cancelAsk(token, id) {
      return readAsk(await call("POST", `/v1/asks/${encodeURIComponent(id)}/cancel`, {}, { headers: bearer(token) }));
    },
    async declineAsk(token, id) {
      return readAsk(await call("POST", `/v1/asks/${encodeURIComponent(id)}/decline`, {}, { headers: bearer(token) }));
    },
    async uploadVoice(token, to, audio) {
      let response: Response;
      try {
        response = await binaryFetch(`${base}/v1/voice?to=${encodeURIComponent(to)}`, {
          method: "POST",
          headers: { "Content-Type": "audio/mp4", ...bearer(token) },
          body: audio as Uint8Array<ArrayBuffer>,
          signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
        });
      } catch {
        throw new RelayError(0, "network_error", "the relay could not be reached");
      }
      const payload: unknown = await response.json().catch(() => undefined);
      if (!response.ok) throw refusal(response.status, response.headers.get("retry-after"), payload);
      const o = obj(payload, "voice note");
      return { id: str(o["id"], "voice id"), durationMs: int(o["durationMs"], "voice length"), size: int(o["size"], "voice size") };
    },
    async uploadAvatar(token, jpeg) {
      let response: Response;
      try {
        response = await binaryFetch(`${base}/v1/avatar`, {
          method: "PUT",
          headers: { "Content-Type": "image/jpeg", ...bearer(token) },
          body: jpeg as Uint8Array<ArrayBuffer>,
          signal: AbortSignal.timeout(VOICE_TIMEOUT_MS),
        });
      } catch {
        throw new RelayError(0, "network_error", "the relay could not be reached");
      }
      if (!response.ok) throw refusal(response.status, response.headers.get("retry-after"), await response.json().catch(() => undefined));
    },
    async deleteAvatar(token) {
      await call("DELETE", "/v1/avatar", undefined, { headers: bearer(token) });
    },
    async downloadAvatar(token, address) {
      let response: Response;
      try {
        response = await binaryFetch(`${base}/v1/avatar/${encodeURIComponent(address)}`, { method: "GET", headers: bearer(token), signal: AbortSignal.timeout(VOICE_TIMEOUT_MS) });
      } catch {
        throw new RelayError(0, "network_error", "the relay could not be reached");
      }
      if (response.status === 404) return null;
      if (!response.ok) throw refusal(response.status, response.headers.get("retry-after"), await response.json().catch(() => undefined));
      const bytes = new Uint8Array(await response.arrayBuffer());
      return bytes.length === 0 || bytes.length > 64 * 1024 ? null : bytes;
    },
    async downloadVoice(token, id) {
      let response: Response;
      try {
        response = await binaryFetch(`${base}/v1/voice/${encodeURIComponent(id)}`, { method: "GET", headers: bearer(token), signal: AbortSignal.timeout(VOICE_TIMEOUT_MS) });
      } catch {
        throw new RelayError(0, "network_error", "the relay could not be reached");
      }
      if (!response.ok) throw refusal(response.status, response.headers.get("retry-after"), await response.json().catch(() => undefined));
      return new Uint8Array(await response.arrayBuffer());
    },
    async createHiyve(token, request) {
      return readHiyve(await call("POST", "/v1/hiyves", request, { headers: bearer(token) }));
    },
    async hiyves(token) {
      const r = obj(await call("GET", "/v1/hiyves", undefined, { headers: bearer(token) }), "hiyves");
      return list(r["hiyves"], "hiyves").map(readHiyve);
    },
    async hiyve(token, id) {
      return readHiyve(await call("GET", `/v1/${path("hiyves", id)}`, undefined, { headers: bearer(token) }));
    },
    async createBill(token, hiyveId, request) {
      return readBill(await call("POST", `/v1/${path("hiyves", hiyveId)}/bills`, { ...request, total: request.total.toString() }, { headers: bearer(token) }));
    },
    async bills(token, hiyveId) {
      const r = obj(await call("GET", `/v1/${path("hiyves", hiyveId)}/bills`, undefined, { headers: bearer(token) }), "bills");
      return list(r["bills"], "bills").map(readBill);
    },
  };
}
