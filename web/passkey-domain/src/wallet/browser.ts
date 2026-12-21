/** The one place the web app touches `window`: it builds the real passkeys, storage and relay for `Onboarding`. */
import { WalletActions } from "./actions.ts";
import { RELAY_URL, USDC_ID, VERIFIER_ID } from "./config.ts";
import { browserTextStore } from "./balance.ts";
import { Onboarding } from "./onboarding.ts";
import { createRelayClient } from "./relayClient.ts";
import { verifyAssertion } from "./verifyAssertion.ts";
import { createSocialClient, type SocialClient } from "./social.ts";
import { browserPasskeys, type PasskeyApi } from "./webauthn.ts";
import { indexedDbWalletStore, type StoredWallet } from "./walletStore.ts";

export function createBrowserRelay() {
  return createRelayClient(RELAY_URL);
}

/** The page's passkeys. They belong to the page's own domain; on the live site that is hiy-passkey.vercel.app (D-105). */
export function createBrowserPasskeys(): PasskeyApi {
  const insideFrame = window.self !== window.top;
  return browserPasskeys({
    credentials: typeof navigator.credentials === "object" && "PublicKeyCredential" in window
      ? { create: (o) => navigator.credentials.create(o as CredentialCreationOptions), get: (o) => navigator.credentials.get(o as CredentialRequestOptions) }
      : undefined,
    rpId: window.location.hostname,
    allowed: window.isSecureContext && !insideFrame,
  });
}

/** Everything a signed-in wallet does (hiys, asks, voice notes, hiyves), wired to the real passkeys and relay. */
export function createBrowserActions(wallet: StoredWallet): { actions: WalletActions; social: SocialClient } {
  const social = createSocialClient(RELAY_URL);
  const actions = new WalletActions({ wallet, passkeys: createBrowserPasskeys(), social, verify: verifyAssertion, usdc: USDC_ID, verifierId: VERIFIER_ID, now: () => Date.now(), sessionStore: browserTextStore() });
  return { actions, social };
}

export function createBrowserOnboarding(passkeyLabel: string): Onboarding {
  return new Onboarding({
    passkeys: createBrowserPasskeys(),
    relay: createBrowserRelay(),
    store: indexedDbWalletStore(),
    verify: verifyAssertion,
    now: () => Date.now(),
    passkeyLabel,
    requestPersistence: async () => navigator.storage?.persist?.(),
  });
}

export { browserTextStore };
