import { concat, predictAccountAddress } from "../../../../shared/core/src/index.ts";
import { ACCOUNT_SALT, FACTORY_ID, NETWORK_PASSPHRASE, VERIFIER_ID } from "./config.ts";

/** The account address of a passkey, worked out on this device with no network (D-015). */
export function deriveAddress(publicKey65: Uint8Array, credentialId: Uint8Array): string {
  return predictAccountAddress({
    passphrase: NETWORK_PASSPHRASE,
    factory: FACTORY_ID,
    verifier: VERIFIER_ID,
    keyData: concat(publicKey65, credentialId),
    salt: ACCOUNT_SALT,
  });
}
