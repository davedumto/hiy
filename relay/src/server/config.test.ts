import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConfigError, loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("has safe defaults: production, no network, so no testnet features", () => {
    const c = loadConfig({});
    assert.equal(c.nodeEnv, "production");
    assert.equal(c.network, undefined);
    assert.equal(c.faucet.enabled, false);
    assert.equal(c.host, "127.0.0.1");
    assert.equal(c.port, 8787);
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

describe("loadConfig: claims and the phone code", () => {
  it("defaults: refund job every 60 seconds, no development OTP", () => {
    const c = loadConfig({});
    assert.equal(c.refundJobIntervalSeconds, 60);
    assert.equal(c.devOtp, false);
  });

  it("reads the refund interval and the development OTP flag", () => {
    const c = loadConfig({ NODE_ENV: "development", REFUND_JOB_INTERVAL_SECONDS: "5", HIY_DEV_OTP: "true", HIY_DEV_OTP_PATH: "x/otp.log" });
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
