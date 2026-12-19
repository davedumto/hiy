/**
 * The JSON samples in docs/vectors/relay-v2 are what the Swift client's tests decode. Here the relay's own schemas
 * check the same files, so the two sides cannot drift: a field renamed on one side fails a test on the other.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import type { ZodType } from "zod";
import * as schemas from "./schemas.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../docs/vectors/relay-v2");
const load = (name: string): { request: unknown; response: unknown } => JSON.parse(readFileSync(join(dir, name), "utf8")) as { request: unknown; response: unknown };

const cases: Array<[string, ZodType | null, ZodType | null]> = [
  ["prepare-create.json", schemas.claimPrepareRequest, schemas.prepareResponse],
  ["prepare-accept.json", schemas.claimPrepareRequest, schemas.prepareResponse],
  ["submit.json", schemas.submitRequest, schemas.submitResponse],
  ["accept-attested.json", schemas.attestedAcceptRequest, schemas.acceptCallResponse],
  ["refund.json", schemas.refundRequest, schemas.acceptCallResponse],
  ["phone-start.json", schemas.phoneStartRequest, schemas.phoneStartResponse],
  ["phone-verify.json", schemas.phoneVerifyRequest, schemas.phoneVerifyResponse],
  ["claims-list.json", null, schemas.claimsResponse],
];

describe("docs/vectors/relay-v2 match the relay's schemas", () => {
  for (const [file, req, res] of cases) {
    it(file, () => {
      const v = load(file);
      if (req) assert.doesNotThrow(() => req.parse(v.request), `${file} request`);
      if (res) assert.doesNotThrow(() => res.parse(v.response), `${file} response`);
    });
  }

  it("error.json has the relay's error envelope", () => {
    const { response } = load("error.json");
    const e = (response as { error: { code: string; message: string } }).error;
    assert.equal(typeof e.code, "string");
    assert.equal(typeof e.message, "string");
  });
});
