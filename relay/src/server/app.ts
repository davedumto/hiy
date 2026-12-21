/**
 * The HTTP layer: validation, App Attest gate, rate limits, error mapping. All behaviour lives in the
 * services; this file only connects them to Fastify.
 */
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from "fastify";
import type { z } from "zod";
import { AccountService } from "./accounts.js";
import type { ChainGateway } from "./chain.js";
import { ClaimService, ClaimStrategy, SponsorshipLog } from "./claims.js";
import type { Attester } from "./escrow.js";
import type { OtpSender } from "./otp.js";
import { PhoneService } from "./phone.js";
import { PreparedCallService } from "./prepared.js";
import { RefundJob } from "./refundJob.js";
import type { RelayConfig } from "./config.js";
import { ApiError } from "./errors.js";
import { KeyedMutex } from "./mutex.js";
import type { Policy } from "./policy.js";
import { FaucetService } from "./faucet.js";
import { RateLimiter, enforceLimit } from "./rateLimit.js";
import { AskService, SessionService } from "./asks.js";
import { HiyveService } from "./hiyves.js";
import { AvatarService, MAX_AVATAR_BYTES } from "./avatars.js";
import { MAX_VOICE_BYTES, VoiceService } from "./voice.js";
import { TagService } from "./tags.js";
import { CredentialService } from "./credentials.js";
import { corsHeaders } from "./cors.js";
import * as schemas from "./schemas.js";
import type { Store } from "./store.js";
import { HiyService } from "./hiys.js";

const MAX_BODY_BYTES = 64 * 1024;

export interface AppDeps {
  config: RelayConfig;
  store: Store;
  chain: ChainGateway;
  policy: Policy;
  now?: () => number;
  /** The deployed escrow (D-041). Without it every /v1/claims and /v1/phone route answers 503. */
  escrow?: string;
  /** The attester that signs phone-verified claims (D-039). Without it phone claims cannot be created. */
  attester?: Attester;
  /** How the phone code is delivered. Without it /v1/phone answers 503. */
  otp?: OtpSender;
  /** Fastify logger options. Defaults to the level in the config. */
  logger?: FastifyServerOptions["logger"];
}

const HEALTH_CHAIN_TIMEOUT_MS = 3_000;

/** Rejects if `promise` has not settled in `ms`. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Validates `data`; the error names the field and says what is wrong. */
export function parseWith<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const problems = result.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
  throw new ApiError("invalid_request", problems.join("; "));
}

declare module "fastify" {
  interface FastifyInstance {
    /** Present when an escrow is configured. The relay starts it; tests run it by hand. */
    refundJob?: RefundJob;
  }
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config, store, chain, policy } = deps;
  const now = deps.now ?? Date.now;

  const app = Fastify({
    logger: deps.logger ?? (config.logLevel === "silent" ? false : { level: config.logLevel }),
    bodyLimit: MAX_BODY_BYTES,
    trustProxy: config.trustProxy,
    // Credential ids go in the path and can be up to 191 bytes (382 hex characters).
    routerOptions: { maxParamLength: 400 },
  });

  const ipLimiter = new RateLimiter(config.rateLimit.perIp, config.rateLimit.windowMs, now);
  const accountLimiter = new RateLimiter(config.rateLimit.perAccount, config.rateLimit.windowMs, now);
  const limitAccount = (key: string): void => enforceLimit(accountLimiter, key, "account");
  const mutex = new KeyedMutex();

  const sponsor = new SponsorshipLog(store, now, (entry, message) => app.log.info(entry, message));
  const accounts = new AccountService({ store, chain, mutex, now, limitAccount });
  const prepared = { store, chain, policy, mutex, now, limitAccount, preparedTtlMs: config.preparedTtlSeconds * 1000 };
  const hiys = new HiyService({ ...prepared, sponsor });
  const tagWindow = config.rateLimit.windowMs;
  const tags = new TagService({
    store, chain, now,
    lookupLimiter: new RateLimiter(config.tags.lookupPerIp, tagWindow, now),
    writeLimiter: new RateLimiter(config.tags.writePerIp, tagWindow, now),
  });
  const credentials = new CredentialService({ store, limiter: new RateLimiter(config.credentialLookupPerIp, tagWindow, now) });
  const faucet = new FaucetService({ store, chain, mutex, now, config: config.faucet });
  const sessions = new SessionService({ store, chain, now });
  const asks = new AskService({ store, chain, now, limitAccount });
  const hiyves = new HiyveService({ store, now, limitAccount });
  const voice = new VoiceService({ store, now, limitAccount });
  const avatars = new AvatarService({ store, now, limitAccount });

  // Claims (D-041): present only when an escrow is deployed.
  const escrow = deps.escrow;
  const claimService = escrow ? new ClaimService({ store, chain, escrow, mutex, now, sponsor, limitAccount }) : undefined;
  const claimPrepare = escrow
    ? new PreparedCallService(prepared, new ClaimStrategy({ store, chain, policy, escrow, now, sponsor, canAttest: deps.attester !== undefined }))
    : undefined;
  const phone = escrow && deps.attester && deps.otp
    ? new PhoneService({ store, chain, escrow, attester: deps.attester, otp: deps.otp, mutex, now, limitAccount })
    : undefined;
  const need = <T>(service: T | undefined, what: string): T => {
    if (service === undefined) throw new ApiError("unavailable", `${what} is not configured on this relay`);
    return service;
  };
  if (claimService) {
    app.decorate("refundJob", new RefundJob(claimService, store, now, (entry, message) => app.log.info(entry, message)));
  }

  // Browser access (D-111): CORS for the configured web origins and no others. First, so a refusal (429, 4xx) carries the
  // headers too and the page can read it. A preflight is answered here and never reaches a route.
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/v1/")) return;
    const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    const preflight = request.method === "OPTIONS";
    for (const [name, value] of Object.entries(corsHeaders(origin, config.webOrigins, preflight))) void reply.header(name, value);
    if (preflight) return reply.code(origin !== undefined && config.webOrigins.includes(origin) ? 204 : 403).send();
    return undefined;
  });

  // Every /v1 request: the per-IP limit.
  app.addHook("onRequest", async (request) => {
    if (!request.url.startsWith("/v1/")) return;
    enforceLimit(ipLimiter, request.ip, "client");
  });

  /**
   * For the host's health check. 200 only when the database answers and the chain RPC answers; otherwise 503, so the host keeps
   * the old deployment and does not route traffic to one that is not ready. Says nothing about the wallets. A good answer is
   * remembered for 5 seconds and a bad one for 1, so polling cannot turn into load on the RPC.
   */
  let readiness: { ok: boolean; until: number } = { ok: false, until: 0 };
  const ready = async (): Promise<boolean> => {
    if (now() < readiness.until) return readiness.ok;
    let ok = false;
    try {
      ok = store.ping() && (await withTimeout(chain.latestLedger(), HEALTH_CHAIN_TIMEOUT_MS)) > 0;
    } catch {
      ok = false;
    }
    readiness = { ok, until: now() + (ok ? 5_000 : 1_000) };
    return ok;
  };
  app.get("/health", async (_request, reply) => {
    if (await ready()) return { status: "ok" };
    return reply.code(503).send({ status: "starting" });
  });

  /** A POST route: validate the body, run the handler, validate the answer before sending it. */
  const post = <B extends z.ZodType, R extends z.ZodType>(
    path: string, body: B, response: R, handler: (req: z.infer<B>) => Promise<z.infer<R>>,
  ): void => {
    app.post(path, async (request) => response.parse(await handler(parseWith(body, request.body))));
  };

  post("/v1/accounts/predict", schemas.predictRequest, schemas.predictResponse, (req) => accounts.predict(req));
  post("/v1/accounts/deploy", schemas.deployRequest, schemas.deployResponse, (req) => accounts.deploy(req));
  post("/v1/hiys/prepare", schemas.prepareRequest, schemas.prepareResponse, (req) => hiys.prepare(req));
  post("/v1/hiys/submit", schemas.submitRequest, schemas.submitResponse, (req) => hiys.submit(req));

  // The wallet of a passkey (D-106): the public descriptor only, rate limited, nothing else.
  app.get("/v1/accounts/by-credential/:credentialId", async (request) => {
    const { credentialId } = parseWith(schemas.credentialParams, request.params);
    return schemas.walletDescriptor.parse(credentials.lookup(credentialId, request.ip));
  });

  // A balance is public on the network; the relay reads it so the browser does not need the network's own address.
  // Remembered for 5 seconds per wallet so a page that refreshes cannot turn into load on the RPC.
  const balanceCache = new Map<string, { view: z.infer<typeof schemas.balanceView>; until: number }>();
  app.get("/v1/accounts/:address/balance", async (request) => {
    const { address } = parseWith(schemas.addressParams, request.params);
    const cached = balanceCache.get(address);
    if (cached && now() < cached.until) return cached.view;
    const view = schemas.balanceView.parse({ address, balance: (await chain.balanceOf(address)).toString(), readAt: now() });
    if (balanceCache.size >= 1000) balanceCache.clear();
    balanceCache.set(address, { view, until: now() + 5_000 });
    return view;
  });

  app.get("/v1/hiys", async (request) => {
    const { account } = parseWith(schemas.directHiysQuery, request.query);
    return schemas.directHiysResponse.parse({ hiys: hiys.list(account) });
  });

  app.get("/v1/hiys/:preparedId", async (request) => {
    const { preparedId } = parseWith(schemas.statusParams, request.params);
    return schemas.statusResponse.parse(await hiys.status(preparedId));
  });

  post("/v1/claims/prepare", schemas.claimPrepareRequest, schemas.prepareResponse, (req) => need(claimPrepare, "claims").prepare(req));
  post("/v1/claims/submit", schemas.submitRequest, schemas.submitResponse, (req) => need(claimPrepare, "claims").submit(req));
  post("/v1/claims/accept", schemas.attestedAcceptRequest, schemas.acceptCallResponse, (req) => need(claimService, "claims").attested(req));
  post("/v1/claims/refund", schemas.refundRequest, schemas.acceptCallResponse, (req) => need(claimService, "claims").refund(req));
  post("/v1/phone/start", schemas.phoneStartRequest, schemas.phoneStartResponse, (req) => need(phone, "phone verification").start(req));
  post("/v1/phone/verify", schemas.phoneVerifyRequest, schemas.phoneVerifyResponse, (req) => need(phone, "phone verification").verify(req));

  app.get("/v1/claims/prepared/:preparedId", async (request) => {
    const { preparedId } = parseWith(schemas.statusParams, request.params);
    return schemas.statusResponse.parse(await need(claimPrepare, "claims").status(preparedId));
  });
  app.get("/v1/claims/:claimId", async (request) => {
    const { claimId } = parseWith(schemas.claimParams, request.params);
    return schemas.claimView.parse(await need(claimService, "claims").get(claimId));
  });
  app.get("/v1/claims", async (request) => {
    const { account } = parseWith(schemas.claimsQuery, request.query);
    return schemas.claimsResponse.parse({ claims: await need(claimService, "claims").list(account) });
  });

  // Tags (D-064): exact lookup only, never a search; writes are signed by the wallet's own key.
  app.get("/v1/tags/:tag", async (request) => {
    const { tag } = parseWith(schemas.tagParams, request.params);
    return schemas.tagView.parse(tags.lookup(tag, request.ip));
  });
  app.get("/v1/tags", async (request) => {
    const { address } = parseWith(schemas.tagOfQuery, request.query);
    return schemas.tagOfResponse.parse(tags.of(address, request.ip));
  });
  app.post("/v1/tags/reserve", async (request) => {
    const body = parseWith(schemas.tagWriteRequest, request.body);
    return schemas.tagView.parse(await tags.reserve(body.tag, body, request.ip));
  });
  app.post("/v1/tags/change", async (request) => {
    const body = parseWith(schemas.tagWriteRequest, request.body);
    return schemas.tagView.parse(await tags.change(body.tag, body, request.ip));
  });
  // Sessions and asks (D-077, D-078): one Touch ID signature opens a day of non-money actions.
  app.post("/v1/session", async (request) => {
    const body = parseWith(schemas.sessionRequest, request.body);
    return schemas.sessionView.parse(await sessions.open(body));
  });
  app.delete("/v1/session", async (request) => {
    sessions.revoke(request.headers.authorization);
    return {};
  });
  app.post("/v1/asks", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.askView.parse(asks.create(me, parseWith(schemas.askCreateRequest, request.body)));
  });
  app.get("/v1/asks", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    const { since } = parseWith(schemas.asksQuery, request.query);
    return schemas.asksResponse.parse({ asks: asks.list(me, since ?? 0) });
  });
  app.post("/v1/asks/:askId/cancel", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.askView.parse(asks.cancel(me, parseWith(schemas.askParams, request.params).askId));
  });
  app.post("/v1/asks/:askId/decline", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.askView.parse(asks.decline(me, parseWith(schemas.askParams, request.params).askId));
  });
  // Hiyves and bills (D-091): members only, session-checked.
  app.post("/v1/hiyves", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.hiyveView.parse(hiyves.create(me, parseWith(schemas.hiyveCreateRequest, request.body)));
  });
  app.get("/v1/hiyves", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.hiyvesResponse.parse({ hiyves: hiyves.list(me) });
  });
  app.get("/v1/hiyves/:hiyveId", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.hiyveView.parse(hiyves.get(me, parseWith(schemas.hiyveParams, request.params).hiyveId));
  });
  app.post("/v1/hiyves/:hiyveId/bills", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.billView.parse(hiyves.createBill(me, parseWith(schemas.hiyveParams, request.params).hiyveId, parseWith(schemas.billCreateRequest, request.body)));
  });
  app.get("/v1/hiyves/:hiyveId/bills", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.billsResponse.parse({ bills: hiyves.listBills(me, parseWith(schemas.hiyveParams, request.params).hiyveId) });
  });
  // Voice notes (D-079): an m4a of at most 1 MB, fetched only by the two wallets.
  app.addContentTypeParser("audio/mp4", { parseAs: "buffer", bodyLimit: MAX_VOICE_BYTES + 1 }, (_request, body, done) => done(null, body));
  app.post("/v1/voice", { bodyLimit: MAX_VOICE_BYTES + 1 }, async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    const { to } = parseWith(schemas.voiceUploadQuery, request.query);
    const meta = voice.upload(me, to, request.body);
    return schemas.voiceView.parse({ id: meta.id, durationMs: meta.durationMs, size: meta.size });
  });
  app.get("/v1/voice/:voiceId", async (request, reply) => {
    const me = sessions.authenticate(request.headers.authorization);
    const { voiceId } = parseWith(schemas.voiceParams, request.params);
    const found = voice.fetch(me, voiceId);
    return reply.header("content-type", "audio/mp4").header("cache-control", "private, no-store").send(found.bytes);
  });
  // Profile pictures (D-120): a JPEG the person chose to share, seen only by wallets they have dealt with.
  app.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: MAX_AVATAR_BYTES + 1 }, (_request, body, done) => done(null, body));
  app.put("/v1/avatar", { bodyLimit: MAX_AVATAR_BYTES + 1 }, async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    return schemas.avatarView.parse(avatars.put(me, request.body));
  });
  app.delete("/v1/avatar", async (request) => {
    const me = sessions.authenticate(request.headers.authorization);
    avatars.remove(me);
    return {};
  });
  app.get("/v1/avatar/:address", async (request, reply) => {
    const me = sessions.authenticate(request.headers.authorization);
    const { address } = parseWith(schemas.addressParams, request.params);
    const found = avatars.fetch(me, address);
    return reply.header("content-type", "image/jpeg").header("cache-control", "private, no-cache").header("etag", `"${found.updatedAt}"`).send(found.bytes);
  });
  // Testnet only: the route does not exist (404, like any unknown path) unless the relay was told it runs on a test network.
  if (config.faucet.enabled) {
    app.post("/v1/faucet", async (request) => {
      const { account } = parseWith(schemas.faucetRequest, request.body);
      return schemas.faucetResponse.parse(await faucet.grant(account, request.ip));
    });
  }

  app.setNotFoundHandler(async (_request, reply) => {
    const error = new ApiError("not_found", "no such route");
    return reply.code(error.status).send(error.toBody());
  });

  app.setErrorHandler(async (error: FastifyError | ApiError, request, reply) => {
    if (error instanceof ApiError) {
      for (const [name, value] of Object.entries(error.headers)) reply.header(name, value);
      // In production the text of a failed call to the network (hosts, sockets, library messages) stays in the log. A
      // transaction hash is kept: it is what a client needs to look the transaction up.
      const hide = config.nodeEnv === "production" && error.code === "network_error" && !/^[0-9a-f]{64}$/.test(error.causeText ?? "");
      if (hide) request.log.warn({ code: error.code, cause: error.causeText }, "network error detail withheld from the answer");
      return reply.code(error.status).send(hide ? new ApiError(error.code, error.message).toBody() : error.toBody());
    }
    // Framework-level client errors: malformed JSON, wrong content type, body too large.
    if (typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500) {
      const apiError = new ApiError(error.statusCode === 413 && (request.url.startsWith("/v1/voice") || request.url.startsWith("/v1/avatar")) ? "too_large" : "invalid_request", error.message);
      return reply.code(apiError.status).send(apiError.toBody());
    }
    request.log.error({ err: error }, "unhandled error");
    const apiError = new ApiError("internal", "internal error");
    return reply.code(apiError.status).send(apiError.toBody());
  });

  return app;
}
