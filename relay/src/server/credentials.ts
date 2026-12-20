/**
 * Finding a wallet from its passkey (D-106). A browser that signs in with a passkey learns the credential id and nothing else:
 * not the public key, not the address. The relay stored both when it deployed the wallet, so it can answer.
 *
 * The answer is the public descriptor only: the address, the credential id (which the asker already has) and the public key.
 * All three are public (they are on the chain). Nothing else about the wallet is returned, and an unknown credential gets the
 * same plain not-found as any other, so the route cannot be used to list wallets. Credential ids are random, 16 bytes or more on
 * every real device, and each client is limited to a few lookups a minute.
 */
import { ApiError } from "./errors.js";
import { RateLimiter, enforceLimit } from "./rateLimit.js";
import type { Store } from "./store.js";

export interface WalletDescriptor {
  address: string;
  credentialId: string;
  publicKey: string;
}

export interface CredentialServiceDeps {
  store: Store;
  limiter: RateLimiter;
}

export class CredentialService {
  constructor(private readonly d: CredentialServiceDeps) {}

  lookup(credentialId: string, client: string): WalletDescriptor {
    enforceLimit(this.d.limiter, client, "client");
    const found = this.d.store.getAccountByCredential(credentialId);
    if (!found) throw new ApiError("not_found", "no Hiy was found for that key");
    return { address: found.address, credentialId: found.credentialId, publicKey: found.publicKey };
  }
}
