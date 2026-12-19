/** Wires the real relay together: store, policy, Stellar gateway, HTTP app. Shared by `main.ts` and the integration test. */
import type { Keypair } from "@stellar/stellar-sdk";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import type { Deployments } from "../deployments.js";
import type { Network } from "../stellar.js";
import { buildApp } from "./app.js";
import { startBackups } from "./backups.js";
import { StellarGateway } from "./chain.js";
import { SenderPool } from "./senders.js";
import { Attester } from "./escrow.js";
import { DevFileOtpSender } from "./otp.js";
import type { RelayConfig } from "./config.js";
import { Policy } from "./policy.js";
import { Store } from "./store.js";

export interface RelayOptions {
  config: RelayConfig;
  net: Network;
  /** The source and fee payer of every transaction. */
  relay: Keypair;
  deployments: Deployments;
  usdcSac: string;
  /** The attester key (`RELAY_ATTESTER_SECRET`). Optional: without it phone payments are off. */
  attester?: Keypair;
  /** Sender accounts (`RELAY_SENDER_SECRETS`). Optional: without them every transaction goes out from the relay account, one at a time. */
  senders?: Keypair[];
  logger?: FastifyServerOptions["logger"];
}

export interface Relay {
  app: FastifyInstance;
  store: Store;
  close(): Promise<void>;
}

export function createRelay(o: RelayOptions): Relay {
  const store = new Store(o.config.dbPath);
  const policy = new Policy({
    usdcSac: o.usdcSac,
    factory: o.deployments.contracts.accountFactory.id,
    escrow: o.deployments.contracts.escrow?.id,
    isKnownAccount: (address) => store.getAccount(address) !== undefined,
  });
  const chain = new StellarGateway({
    net: o.net,
    relay: o.relay,
    deployments: o.deployments,
    usdcSac: o.usdcSac,
    policy,
    pollSeconds: o.config.submitPollSeconds,
    ...(o.senders && o.senders.length > 0 ? { senders: new SenderPool(o.senders) } : {}),
  });
  const escrow = o.deployments.contracts.escrow?.id;
  const app = buildApp({
    config: o.config, store, chain, policy,
    ...(escrow === undefined ? {} : { escrow }),
    ...(o.attester === undefined ? {} : { attester: new Attester(o.attester) }),
    ...(o.config.devOtp ? { otp: new DevFileOtpSender(o.config.devOtpPath) } : {}),
    ...(o.logger === undefined ? {} : { logger: o.logger }),
  });
  app.refundJob?.start(o.config.refundJobIntervalSeconds * 1000);
  const stopBackups = startBackups(store, o.config.backups.dir, o.config.backups.keep, o.config.backups.everyHours, (message, detail) => app.log.info(detail ?? {}, message));
  return {
    app,
    store,
    close: async () => {
      stopBackups();
      app.refundJob?.stop();
      await app.close();
      store.close();
    },
  };
}
