/**
 * Relay configuration from the environment. Everything has a default that is safe for local
 * development, except the one thing that must never be left open in production: attestation.
 */
import { z } from "zod";
import { assertDevOtpAllowed } from "./otp.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Only the literal strings "true" and "false". "1", "yes" and "" are mistakes, not booleans. */
const strictBoolean = z.enum(["true", "false"]).transform((v) => v === "true");

const positiveInt = z.coerce.number().int().positive().max(2_147_483_647);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  HIY_DB_PATH: z.string().min(1).default("data/relay.sqlite"),
  /** Development only: accept requests without App Attest, with a warning on each one. */
  HIY_DEV_SKIP_ATTEST: strictBoolean.default(false),
  RATE_LIMIT_WINDOW_MS: positiveInt.default(60_000),
  RATE_LIMIT_PER_IP: positiveInt.default(120),
  RATE_LIMIT_PER_ACCOUNT: positiveInt.default(30),
  /** How long a prepared transfer can still be submitted. */
  PREPARED_TTL_SECONDS: positiveInt.default(900),
  /** Seconds /submit waits for the transaction to land before answering "pending". */
  SUBMIT_POLL_SECONDS: positiveInt.default(30),
  /** Read the client address from X-Forwarded-For. Only behind a proxy that sets it. */
  TRUST_PROXY: strictBoolean.default(false),
  /** Seconds between refund job passes (D-040). */
  REFUND_JOB_INTERVAL_SECONDS: positiveInt.default(60),
  /** Development only: the "SMS" is a line in a local file (there is no SMS provider yet). Refused in production. */
  HIY_DEV_OTP: strictBoolean.default(false),
  /** Where the development sender writes codes. */
  HIY_DEV_OTP_PATH: z.string().min(1).default("data/dev-otp.log"),
  /** Testnet faucet for new wallets. Only on outside production; asking for it in production is refused. */
  FAUCET_ENABLED: strictBoolean.optional(),
  /** Base units (7 decimals): 200000000 is 20 USDC. */
  FAUCET_AMOUNT_BASE_UNITS: z.coerce.bigint().positive().default(200_000_000n),
  FAUCET_PER_IP_PER_DAY: positiveInt.default(5),
  FAUCET_DAILY_CAP: positiveInt.default(200),
  /** Exact tag lookups and tag changes, per client per window. */
  TAG_LOOKUP_PER_IP: positiveInt.default(30),
  TAG_WRITE_PER_IP: positiveInt.default(10),
  /** Hours between database backups into BACKUP_DIR; 0 is off. */
  BACKUP_EVERY_HOURS: z.coerce.number().int().min(0).max(720).default(0),
  BACKUP_DIR: z.string().min(1).default("data/backups"),
  BACKUP_KEEP: positiveInt.max(100).default(3),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export interface RelayConfig {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  dbPath: string;
  devSkipAttest: boolean;
  rateLimit: { windowMs: number; perIp: number; perAccount: number };
  preparedTtlSeconds: number;
  submitPollSeconds: number;
  trustProxy: boolean;
  refundJobIntervalSeconds: number;
  devOtp: boolean;
  devOtpPath: string;
  faucet: { enabled: boolean; amount: bigint; perIpPerDay: number; dailyCap: number };
  tags: { lookupPerIp: number; writePerIp: number };
  backups: { everyHours: number; dir: string; keep: number };
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`invalid relay configuration: ${problems}`);
  }
  const e = parsed.data;
  assertAttestationCanBeSkipped(e.NODE_ENV, e.HIY_DEV_SKIP_ATTEST);
  assertDevOtpAllowed(e.NODE_ENV, e.HIY_DEV_OTP);
  if (e.NODE_ENV === "production" && e.FAUCET_ENABLED === true) throw new ConfigError("FAUCET_ENABLED=true is not allowed when NODE_ENV=production");
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    dbPath: e.HIY_DB_PATH,
    devSkipAttest: e.HIY_DEV_SKIP_ATTEST,
    rateLimit: { windowMs: e.RATE_LIMIT_WINDOW_MS, perIp: e.RATE_LIMIT_PER_IP, perAccount: e.RATE_LIMIT_PER_ACCOUNT },
    preparedTtlSeconds: e.PREPARED_TTL_SECONDS,
    submitPollSeconds: e.SUBMIT_POLL_SECONDS,
    trustProxy: e.TRUST_PROXY,
    refundJobIntervalSeconds: e.REFUND_JOB_INTERVAL_SECONDS,
    devOtp: e.HIY_DEV_OTP,
    devOtpPath: e.HIY_DEV_OTP_PATH,
    faucet: {
      enabled: e.NODE_ENV !== "production" && (e.FAUCET_ENABLED ?? true),
      amount: e.FAUCET_AMOUNT_BASE_UNITS, perIpPerDay: e.FAUCET_PER_IP_PER_DAY, dailyCap: e.FAUCET_DAILY_CAP,
    },
    tags: { lookupPerIp: e.TAG_LOOKUP_PER_IP, writePerIp: e.TAG_WRITE_PER_IP },
    backups: { everyHours: e.BACKUP_EVERY_HOURS, dir: e.BACKUP_DIR, keep: e.BACKUP_KEEP },
    logLevel: e.LOG_LEVEL,
  };
}

/** The one rule that must hold wherever the config came from: production never skips attestation. */
export function assertAttestationCanBeSkipped(nodeEnv: string, devSkipAttest: boolean): void {
  if (nodeEnv === "production" && devSkipAttest) {
    throw new ConfigError("HIY_DEV_SKIP_ATTEST=true is not allowed when NODE_ENV=production");
  }
}
