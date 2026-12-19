import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigError, assertAttestationCanBeSkipped, loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("has safe local defaults and does not skip attestation", () => {
    const c = loadConfig({});
    assert.equal(c.nodeEnv, "development");
    assert.equal(c.host, "127.0.0.1");
    assert.equal(c.port, 8787);
    assert.equal(c.devSkipAttest, false);
    assert.equal(c.preparedTtlSeconds, 900);
    assert.deepEqual(c.rateLimit, { windowMs: 60_000, perIp: 120, perAccount: 30 });
    assert.equal(c.trustProxy, false);
  });

  it("reads overrides", () => {
    const c = loadConfig({ PORT: "9000", RATE_LIMIT_PER_IP: "5", RATE_LIMIT_PER_ACCOUNT: "2", RATE_LIMIT_WINDOW_MS: "1000", PREPARED_TTL_SECONDS: "60", HIY_DB_PATH: "/tmp/x.sqlite" });
    assert.equal(c.port, 9000);
    assert.deepEqual(c.rateLimit, { windowMs: 1000, perIp: 5, perAccount: 2 });
    assert.equal(c.preparedTtlSeconds, 60);
    assert.equal(c.dbPath, "/tmp/x.sqlite");
  });

  it("accepts the skip flag only as the exact strings true or false", () => {
    assert.equal(loadConfig({ HIY_DEV_SKIP_ATTEST: "true" }).devSkipAttest, true);
    assert.equal(loadConfig({ HIY_DEV_SKIP_ATTEST: "false" }).devSkipAttest, false);
    for (const bad of ["1", "yes", "TRUE", "True", "", " true"]) {
      assert.throws(() => loadConfig({ HIY_DEV_SKIP_ATTEST: bad }), ConfigError, `value ${JSON.stringify(bad)}`);
    }
  });

  it("refuses to start with attestation skipped in production", () => {
    assert.throws(() => loadConfig({ NODE_ENV: "production", HIY_DEV_SKIP_ATTEST: "true" }), /not allowed when NODE_ENV=production/);
    assert.equal(loadConfig({ NODE_ENV: "production" }).devSkipAttest, false);
    assert.equal(loadConfig({ NODE_ENV: "test", HIY_DEV_SKIP_ATTEST: "true" }).devSkipAttest, true);
  });

  it("rejects an unknown NODE_ENV rather than treating it as development", () => {
    assert.throws(() => loadConfig({ NODE_ENV: "prod" }), ConfigError);
    assert.throws(() => loadConfig({ NODE_ENV: "Production" }), ConfigError);
  });

  it("rejects out-of-range and non-numeric numbers, naming the variable", () => {
    for (const env of [{ PORT: "70000" }, { PORT: "-1" }, { PORT: "abc" }, { RATE_LIMIT_PER_IP: "0" }, { RATE_LIMIT_PER_ACCOUNT: "1.5" }, { PREPARED_TTL_SECONDS: "0" }]) {
      assert.throws(() => loadConfig(env), (e: unknown) => e instanceof ConfigError && e.message.includes(Object.keys(env)[0]!), JSON.stringify(env));
    }
  });
});

describe("assertAttestationCanBeSkipped", () => {
  it("only fails for production with the flag set", () => {
    assert.throws(() => assertAttestationCanBeSkipped("production", true), ConfigError);
    for (const env of ["development", "test", "production"]) assert.doesNotThrow(() => assertAttestationCanBeSkipped(env, false));
    for (const env of ["development", "test"]) assert.doesNotThrow(() => assertAttestationCanBeSkipped(env, true));
  });
});

describe("loadConfig: claims and the phone code", () => {
  it("defaults: refund job every 60 seconds, no development OTP", () => {
    const c = loadConfig({});
    assert.equal(c.refundJobIntervalSeconds, 60);
    assert.equal(c.devOtp, false);
  });

  it("reads the refund interval and the development OTP flag", () => {
    const c = loadConfig({ REFUND_JOB_INTERVAL_SECONDS: "5", HIY_DEV_OTP: "true", HIY_DEV_OTP_PATH: "x/otp.log" });
    assert.equal(c.refundJobIntervalSeconds, 5);
    assert.equal(c.devOtp, true);
    assert.equal(c.devOtpPath, "x/otp.log");
  });

  it("refuses the development OTP in production, and a zero or non-numeric interval", () => {
    assert.throws(() => loadConfig({ NODE_ENV: "production", HIY_DEV_OTP: "true" }), /HIY_DEV_OTP/);
    for (const bad of ["0", "-1", "soon", "1.5"]) assert.throws(() => loadConfig({ REFUND_JOB_INTERVAL_SECONDS: bad }), ConfigError, bad);
    assert.throws(() => loadConfig({ HIY_DEV_OTP: "1" }), ConfigError);
  });
});
