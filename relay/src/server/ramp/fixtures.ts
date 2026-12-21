/** Linq's answers, shaped exactly as the reference shows them (llms-full.txt, fetched 2026-12-21). Values are made up. */
import { Keypair } from "@stellar/stellar-sdk";
import { MAINNET_USDC_ISSUER } from "../../stellar.js";

export const API_KEY = "linq_test_key_not_a_real_one_0123456789";
export const WEBHOOK_SECRET = "whsec_test_secret_not_a_real_one";
export const INBOX = Keypair.random().publicKey();
export const DEPOSIT = Keypair.random().publicKey();

export const bank = { bankCode: "033", accountNumber: "1234567890" };
export const verifyBankAnswer = { accountName: "John Doe", bankName: "United Bank for Africa", accountNumber: "1234567890", bankCode: "033" };

export const offrampAnswer = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456",
  walletAddress: DEPOSIT,
  coinType: `USDC:${MAINNET_USDC_ISSUER}`,
  coin: "usdc",
  chain: "stellar",
  amountStableCoin: 1.0,
  amountNGN: 1655.0,
  rate: 1655.0,
  currency: "NGN",
  status: "initiated",
  depositDigest: "",
  ...over,
});

export const statusAnswer = (status: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "3f7c1b2a-84e9-4c11-b3d2-0a9f7e123456", status, amountStableCoin: 1.0, amountNGN: 1655.0, currency: "NGN",
  created: "2026-06-07T14:00:00Z", updated: "2026-06-07T14:04:33Z", ...over,
});

export const onrampAnswer = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  orderId: "47ca0421-1111-2222-3333-444455556666", customerRef: "user_789", accountNumber: "9876543210", bankName: "Wema Bank", amountNgn: 1596.08,
  amountStableCoin: 1, fee: 50.0, expiresAt: "2026-10-01T02:38:40Z", status: "awaiting payment", accountName: "Linq Onramp Payment", ...over,
});

export const onrampStatusAnswer = (status: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  orderId: "47ca0421-1111-2222-3333-444455556666", customerRef: "user_789", status, amount: 1, amountNgn: 1596.08, bankName: "Wema Bank", accountNumber: "9876543210",
  accountName: "Linq Onramp Payment", ...over,
});

/** A scripted `fetch`: each call takes the next reply; every request is recorded. */
export interface Recorded { url: string; method: string; headers: Record<string, string>; body: unknown }
export type Reply = { status?: number; json?: unknown; text?: string } | Error;

export function scripted(replies: Reply[]): { fetch: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  let next = 0;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url), method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string> | undefined) },
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const reply = replies[next++];
    if (reply === undefined) throw new Error(`no scripted reply for call ${next}`);
    if (reply instanceof Error) throw reply;
    const status = reply.status ?? 200;
    return new Response(reply.text ?? JSON.stringify(reply.json ?? {}), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetch: fakeFetch, calls };
}
