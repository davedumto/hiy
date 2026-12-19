/** `/v1/accounts/predict` and `/v1/accounts/deploy`. */
import { webAuthnKeyData } from "../smartAccount.js";
import type { ChainGateway } from "./chain.js";
import { ApiError } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import { requestHash } from "./requestHash.js";
import type { DeployRequest, PredictRequest } from "./schemas.js";
import type { Store } from "./store.js";

export interface AccountServiceDeps {
  store: Store;
  chain: ChainGateway;
  mutex: KeyedMutex;
  now: () => number;
  /** Counts a request against an account's limit. Throws `rate_limited`. */
  limitAccount: (key: string) => void;
}

export class AccountService {
  constructor(private readonly d: AccountServiceDeps) {}

  async predict(req: PredictRequest): Promise<{ address: string }> {
    this.d.limitAccount(req.credentialId);
    return { address: await this.d.chain.predictAddress(this.keyData(req)) };
  }

  /**
   * Idempotent on `idempotencyKey`. Two locks, always taken in this order: the key (so a retry waits
   * for the first attempt and then reads its stored answer) and the address (so two keys for the same
   * passkey cannot both send a deploy).
   */
  deploy(req: DeployRequest): Promise<{ address: string; txHash: string | null }> {
    this.d.limitAccount(req.credentialId);
    const keyData = this.keyData(req);
    const hash = requestHash([req.credentialId, req.publicKey]);

    return this.d.mutex.run(`deploy-key:${req.idempotencyKey}`, async () => {
      const previous = this.d.store.getDeployRequest(req.idempotencyKey);
      if (previous) {
        if (previous.requestHash !== hash) throw new ApiError("conflict", "idempotencyKey was already used with a different request");
        return { address: previous.address, txHash: previous.txHash };
      }

      const address = await this.d.chain.predictAddress(keyData);
      return this.d.mutex.run(`deploy-address:${address}`, async () => {
        const known = this.d.store.getAccount(address);
        let txHash: string | null;
        if (await this.d.chain.contractExists(address)) {
          txHash = known?.deployTxHash ?? null; // already on chain: nothing to send
        } else {
          const deployed = await this.d.chain.deployAccount(keyData);
          if (deployed.address !== address) throw new ApiError("internal", "the factory deployed a different address than predicted");
          txHash = deployed.txHash;
        }
        const now = this.d.now();
        const account = this.d.store.putAccount({ address, credentialId: req.credentialId, publicKey: req.publicKey, deployTxHash: txHash, createdAt: now });
        this.d.store.putDeployRequest({ idempotencyKey: req.idempotencyKey, requestHash: hash, address, txHash: account.deployTxHash, createdAt: now });
        return { address, txHash: account.deployTxHash };
      });
    });
  }

  private keyData(req: { credentialId: string; publicKey: string }): Buffer {
    try {
      return webAuthnKeyData(Buffer.from(req.publicKey, "hex"), Buffer.from(req.credentialId, "hex"));
    } catch (e) {
      throw new ApiError("invalid_request", (e as Error).message);
    }
  }
}
