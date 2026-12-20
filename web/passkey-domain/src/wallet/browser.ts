/** The one place the web app touches `window`: it builds the real passkeys, storage and relay for `Onboarding`. */
import { RELAY_URL } from "./config.ts";
import { browserTextStore } from "./balance.ts";
import { Onboarding } from "./onboarding.ts";
import { createRelayClient } from "./relayClient.ts";
import { verifyAssertion } from "./verifyAssertion.ts";
import { browserPasskeys } from "./webauthn.ts";
import { indexedDbWalletStore } from "./walletStore.ts";

export function createBrowserRelay() {
  return createRelayClient(RELAY_URL);
}

export function createBrowserOnboarding(passkeyLabel: string): Onboarding {
  const insideFrame = window.self !== window.top;
  return new Onboarding({
    passkeys: browserPasskeys({
      credentials: typeof navigator.credentials === "object" && "PublicKeyCredential" in window
        ? { create: (o) => navigator.credentials.create(o as CredentialCreationOptions), get: (o) => navigator.credentials.get(o as CredentialRequestOptions) }
        : undefined,
      // The passkey belongs to the page's own domain; on the live site that is hiy-passkey.vercel.app (D-105).
      rpId: window.location.hostname,
      allowed: window.isSecureContext && !insideFrame,
    }),
    relay: createBrowserRelay(),
    store: indexedDbWalletStore(),
    verify: verifyAssertion,
    now: () => Date.now(),
    passkeyLabel,
    requestPersistence: async () => navigator.storage?.persist?.(),
  });
}

export { browserTextStore };
