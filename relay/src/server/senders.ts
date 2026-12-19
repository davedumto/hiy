/**
 * The pool of sender accounts (D-029, D-092).
 *
 * Every transaction the relay sends has a source account, and an account's sequence number only moves forward when a
 * transaction confirms, so one account can have one transaction in flight. With one account the whole relay sends one
 * transaction per ledger. With a pool, each transaction leases a free account for as long as it is in flight, so as many
 * run at once as there are accounts and none of them ever shares a sequence number. The others wait in order.
 */
import type { Keypair } from "@stellar/stellar-sdk";

export class SenderPool {
  private readonly free: Keypair[];
  private readonly waiting: Array<(account: Keypair) => void> = [];

  constructor(readonly accounts: readonly Keypair[]) {
    if (accounts.length === 0) throw new Error("a sender pool needs at least one account");
    const keys = new Set(accounts.map((a) => a.publicKey()));
    if (keys.size !== accounts.length) throw new Error("a sender pool cannot hold the same account twice");
    this.free = [...accounts];
  }

  get size(): number {
    return this.accounts.length;
  }

  /** Runs `work` with an account no other work is using, and gives the account back when it ends, however it ends. */
  async lease<T>(work: (account: Keypair) => Promise<T>): Promise<T> {
    const account = this.free.shift() ?? (await new Promise<Keypair>((resolve) => this.waiting.push(resolve)));
    try {
      return await work(account);
    } finally {
      const next = this.waiting.shift();
      if (next) next(account);
      else this.free.push(account);
    }
  }
}

/** The sender secrets in `RELAY_SENDER_SECRETS` (comma separated). Never printed; a malformed one fails with its position only. */
export function senderKeypairs(env: NodeJS.ProcessEnv, fromSecret: (secret: string) => Keypair): Keypair[] {
  const raw = env["RELAY_SENDER_SECRETS"];
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter((s) => s.length > 0).map((secret, i) => {
    try {
      return fromSecret(secret);
    } catch {
      throw new Error(`RELAY_SENDER_SECRETS entry ${i + 1} is not a valid Stellar secret key`);
    }
  });
}
