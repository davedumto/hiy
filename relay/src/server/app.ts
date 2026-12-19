/**
 * The HTTP layer: validation, App Attest gate, rate limits, error mapping. All behaviour lives in the
 * services; this file only connects them to Fastify.
 */
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { z } from "zod";
import { AccountService } from "./accounts.js";
import { createAttestGuard } from "./attest.js";
import type { ChainGateway } from "./chain.js";
import { assertAttestationCanBeSkipped, type RelayConfig } from "./config.js";
import { ApiError } from "./errors.js";
import { KeyedMutex } from "./mutex.js";
import type { Policy } from "./policy.js";
import { RateLimiter, enforceLimit } from "./rateLimit.js";
import * as schemas from "./schemas.js";
import type { Store } from "./store.js";
import { TransferService } from "./transfers.js";

const MAX_BODY_BYTES = 64 * 1024;

export interface AppDeps {
  config: RelayConfig;
  store: Store;
  chain: ChainGateway;
  policy: Policy;
  now?: () => number;
  /** Fastify logger options. Defaults to the level in the config. */
  logger?: FastifyServerOptions["logger"];
}

/** Validates `data`; the error names the field and says what is wrong. */
export function parseWith<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const problems = result.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
  throw new ApiError("invalid_request", problems.join("; "));
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, store, chain, policy } = deps;
  assertAttestationCanBeSkipped(config.nodeEnv, config.devSkipAttest);
  const now = deps.now ?? Date.now;

  const app = Fastify({
    logger: deps.logger ?? (config.logLevel === "silent" ? false : { level: config.logLevel }),
    bodyLimit: MAX_BODY_BYTES,
    trustProxy: config.trustProxy,
  });

  const ipLimiter = new RateLimiter(config.rateLimit.perIp, config.rateLimit.windowMs, now);
  const accountLimiter = new RateLimiter(config.rateLimit.perAccount, config.rateLimit.windowMs, now);
  const limitAccount = (key: string): void => enforceLimit(accountLimiter, key, "account");
  const attest = createAttestGuard({ nodeEnv: config.nodeEnv, skip: config.devSkipAttest });
  const mutex = new KeyedMutex();

  const accounts = new AccountService({ store, chain, mutex, now, limitAccount });
  const transfers = new TransferService({
    store, chain, policy, mutex, now, limitAccount,
    preparedTtlMs: config.preparedTtlSeconds * 1000,
  });

  // Every /v1 request: per-IP limit, then the attestation gate.
  app.addHook("onRequest", async (request) => {
    if (!request.url.startsWith("/v1/")) return;
    enforceLimit(ipLimiter, request.ip, "client");
    attest(request.log, request);
  });

  /** A POST route: validate the body, run the handler, validate the answer before sending it. */
  const post = <B extends z.ZodType, R extends z.ZodType>(
    path: string, body: B, response: R, handler: (req: z.infer<B>) => Promise<z.infer<R>>,
  ): void => {
    app.post(path, async (request) => response.parse(await handler(parseWith(body, request.body))));
  };

  post("/v1/accounts/predict", schemas.predictRequest, schemas.predictResponse, (req) => accounts.predict(req));
  post("/v1/accounts/deploy", schemas.deployRequest, schemas.deployResponse, (req) => accounts.deploy(req));
  post("/v1/transfers/prepare", schemas.prepareRequest, schemas.prepareResponse, (req) => transfers.prepare(req));
  post("/v1/transfers/submit", schemas.submitRequest, schemas.submitResponse, (req) => transfers.submit(req));

  app.get("/v1/transfers/:preparedId", async (request) => {
    const { preparedId } = parseWith(schemas.statusParams, request.params);
    return schemas.statusResponse.parse(await transfers.status(preparedId));
  });

  app.setNotFoundHandler(async (_request, reply) => {
    const error = new ApiError("not_found", "no such route");
    return reply.code(error.status).send(error.toBody());
  });

  app.setErrorHandler(async (error: FastifyError | ApiError, request, reply) => {
    if (error instanceof ApiError) {
      for (const [name, value] of Object.entries(error.headers)) reply.header(name, value);
      return reply.code(error.status).send(error.toBody());
    }
    // Framework-level client errors: malformed JSON, wrong content type, body too large.
    if (typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      const apiError = new ApiError("invalid_request", error.message);
      return reply.code(apiError.status).send(apiError.toBody());
    }
    request.log.error({ err: error }, "unhandled error");
    const apiError = new ApiError("internal", "internal error");
    return reply.code(apiError.status).send(apiError.toBody());
  });

  return app;
}
