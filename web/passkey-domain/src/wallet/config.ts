/** What the web app needs to know about the network and the relay. Public values only. */
import deployments from "../../../../contracts/deployments/testnet.json";

export const NETWORK_PASSPHRASE: string = deployments.networkPassphrase;
export const FACTORY_ID: string = deployments.contracts.accountFactory.id;
export const VERIFIER_ID: string = deployments.contracts.webauthnVerifier.id;
/** The canonical test USDC contract (Circle's test token, D-036). */
export const USDC_ID: string = deployments.contracts.escrow.constructorArgs.usdc;
/** One account per passkey: the factory salt is fixed (docs/relay-v1.md). */
export const ACCOUNT_SALT = 0;

/** The hosted relay. `NEXT_PUBLIC_RELAY_URL` points a local build at another one; the CSP must allow it (ops/web/csp.mjs). */
export const RELAY_URL: string = process.env["NEXT_PUBLIC_RELAY_URL"] ?? "https://relay-production-46f25af5.up.railway.app";
