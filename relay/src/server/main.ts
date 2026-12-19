/**
 * Starts the relay: `npm run start`. Needs `relay/.env` with RELAY_SOURCE_SECRET (never printed) and
 * the contracts deployed (`npm run deploy:contracts`). Testnet only.
 */
import { readDeployments } from "../deployments.js";
import { Keypair } from "@stellar/stellar-sdk";
import { circleTestnetUsdc, connect, loadEnv, relayKeypair } from "../stellar.js";
import { senderKeypairs } from "./senders.js";
import { loadConfig } from "./config.js";
import { createRelay } from "./relay.js";

export async function main(): Promise<void> {
  loadEnv();
  const config = loadConfig();
  const net = connect();
  const relay = relayKeypair();
  const deployments = readDeployments();
  const usdcSac = circleTestnetUsdc().contractId(net.passphrase);

  // The attester key is optional; it is never printed. Without it phone payments are off.
  const attesterSecret = process.env["RELAY_ATTESTER_SECRET"];
  const attester = attesterSecret ? Keypair.fromSecret(attesterSecret) : undefined;
  const senders = senderKeypairs(process.env, (s) => Keypair.fromSecret(s));
  const server = createRelay({ config, net, relay, deployments, usdcSac, senders, ...(attester ? { attester } : {}) });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void server.close().then(() => process.exit(0)));
  }

  await server.app.listen({ host: config.host, port: config.port });
  server.app.log.info(
    { relay: relay.publicKey(), escrow: deployments.contracts.escrow?.id ?? "not deployed", attester: attester?.publicKey() ?? "not configured", senders: senders.length, factory: deployments.contracts.accountFactory.id, verifier: deployments.contracts.webauthnVerifier.id, usdcSac, passphrase: net.passphrase },
    "relay ready",
  );
  if (config.devSkipAttest) server.app.log.warn("HIY_DEV_SKIP_ATTEST=true: App Attest is NOT enforced");
}

await main();
