/** The testnet faucet (D-064): 20 test USDC to a new wallet, once. Off in production. */
import { ApiError } from "./errors.js";
import type { ChainGateway } from "./chain.js";
import type { KeyedMutex } from "./mutex.js";
import { RateLimiter, enforceLimit } from "./rateLimit.js";
import type { Store } from "./store.js";

export interface FaucetConfig {
  enabled: boolean;
  /** Base units (7 decimals). */
  amount: bigint;
  perIpPerDay: number;
  dailyCap: number;
}

export interface FaucetDeps {
  store: Store;
  chain: ChainGateway;
  mutex: KeyedMutex;
  now: () => number;
  config: FaucetConfig;
}

const DAY_SECONDS = 24 * 3600;

export class FaucetService {
  private readonly ipLimiter: RateLimiter;

  constructor(private readonly d: FaucetDeps) {
    this.ipLimiter = new RateLimiter(Math.max(1, d.config.perIpPerDay), DAY_SECONDS * 1000, d.now);
  }

  async grant(address: string, client: string): Promise<{ amount: string; txHash: string }> {
    if (!this.d.config.enabled) throw new ApiError("unavailable", "the test money faucet is off on this relay");
    enforceLimit(this.ipLimiter, client, "client");
    return this.d.mutex.run(`faucet:${address}`, async () => {
      const now = Math.floor(this.d.now() / 1000);
      if (this.d.store.countFaucetGrantsSince(now - DAY_SECONDS) >= this.d.config.dailyCap) {
        throw new ApiError("unavailable", "the test money faucet is empty for today; try again tomorrow");
      }
      if (!this.d.store.beginFaucetGrant(address, this.d.config.amount, now)) {
        throw new ApiError("conflict", "this wallet already got its test money");
      }
      try {
        const sent = await this.d.chain.sendFaucet(address, this.d.config.amount);
        if (sent.outcome.status === "pending") {
          // It may still land, so the grant stays: asking again must not pay twice.
          this.d.store.finishFaucetGrant(address, sent.txHash);
          throw new ApiError("network_error", "the faucet transaction is not confirmed yet; check again shortly", { cause: sent.txHash });
        }
        if (sent.outcome.status === "failed") throw new ApiError("transaction_failed", "the faucet transaction failed", { cause: sent.outcome.cause });
        this.d.store.finishFaucetGrant(address, sent.txHash);
        return { amount: this.d.config.amount.toString(), txHash: sent.txHash };
      } catch (e) {
        this.d.store.cancelFaucetGrant(address);
        throw e;
      }
    });
  }
}
