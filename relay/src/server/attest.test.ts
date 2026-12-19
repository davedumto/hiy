import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAttestGuard } from "./attest.js";
import { ApiError } from "./errors.js";

function recorder(): { log: { warn: (obj: object, msg: string) => void }; warnings: string[] } {
  const warnings: string[] = [];
  return { warnings, log: { warn: (_o, msg) => warnings.push(msg) } };
}
const request = { method: "POST", url: "/v1/accounts/predict" };

describe("attest guard", () => {
  it("with the skip flag set in development it lets every request through and warns once a minute", () => {
    const { log, warnings } = recorder();
    let clock = 1_000_000;
    const guard = createAttestGuard({ nodeEnv: "development", skip: true, now: () => clock });
    for (let i = 0; i < 3; i++) guard(log, request);
    assert.equal(warnings.length, 1, "three requests in the same minute, one warning");
    assert.match(warnings[0]!, /SKIPPED/);
    clock += 59_999;
    guard(log, request);
    assert.equal(warnings.length, 1);
    clock += 1;
    guard(log, request);
    assert.equal(warnings.length, 2, "a minute later it says so again");
  });

  it("without the flag it rejects every request with attestation_required and does not warn", () => {
    const { log, warnings } = recorder();
    for (const nodeEnv of ["development", "test", "production"] as const) {
      const guard = createAttestGuard({ nodeEnv, skip: false });
      assert.throws(() => guard(log, request), (e: unknown) => e instanceof ApiError && e.code === "attestation_required" && e.status === 401);
    }
    assert.equal(warnings.length, 0);
  });

  it("in production it rejects even if the flag is somehow set", () => {
    const { log, warnings } = recorder();
    const guard = createAttestGuard({ nodeEnv: "production", skip: true });
    assert.throws(() => guard(log, request), (e: unknown) => e instanceof ApiError && e.code === "attestation_required");
    assert.equal(warnings.length, 0);
  });
});
