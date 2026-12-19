/** Wires the real relay together: store, policy, Stellar gateway, HTTP app. Shared by `main.ts` and the integration test. */
import type { Keypair } from "@stellar/stellar-sdk";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import type { Deployments } from "../deployments.js";
import type { Network } from "../stellar.js";
import { buildApp } from "./app.js";
import { StellarGateway } from "./chain.js";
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
    isKnownAccount: (address) => store.getAccount(address) !== undefined,
  });
  const chain = new StellarGateway({
    net: o.net,
    relay: o.relay,
    deployments: o.deployments,
    usdcSac: o.usdcSac,
    policy,
    pollSeconds: o.config.submitPollSeconds,
  });
  const app = buildApp({ config: o.config, store, chain, policy, ...(o.logger === undefined ? {} : { logger: o.logger }) });
  return {
    app,
    store,
    close: async () => {
      await app.close();
      store.close();
    },
  };
}
