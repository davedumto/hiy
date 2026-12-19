import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { z } from "zod";
import * as s from "./schemas.js";
import { accountAddress, contractAddress } from "./testSupport/fakeChain.js";
import { fixture } from "./testSupport/fixtures.js";

const ok = (schema: z.ZodType, value: unknown): boolean => schema.safeParse(value).success;

describe("shared samples (docs/vectors/relay-v1)", () => {
  const pairs: Array<[string, z.ZodType | null, z.ZodType]> = [
    ["predict", s.predictRequest, s.predictResponse],
    ["deploy", s.deployRequest, s.deployResponse],
    ["prepare", s.prepareRequest, s.prepareResponse],
    ["submit", s.submitRequest, s.submitResponse],
    ["status-success", null, s.statusResponse],
    ["status-failed", null, s.statusResponse],
    ["status-rejected", null, s.statusResponse],
    ["error", null, s.errorResponse],
  ];
  for (const [name, request, response] of pairs) {
    it(`${name}: request and response satisfy the relay's schemas`, () => {
      const f = fixture(name);
      if (request) assert.deepEqual(request.parse(f.request), f.request);
      else assert.equal(f.request, null);
      assert.deepEqual(response.parse(f.response), f.response);
    });
  }

  it("every schema rejects an added unknown field", () => {
    for (const [name, request, response] of pairs) {
      const f = fixture(name);
      if (request) assert.equal(ok(request, { ...f.request, extra: 1 }), false, `${name} request`);
      assert.equal(ok(response, { ...f.response, extra: 1 }), false, `${name} response`);
    }
  });
});

describe("request fields", () => {
  const key = "04" + "ab".repeat(64);
  const base = { credentialId: "a2".repeat(16), publicKey: key };

  it("credentialId: lowercase even-length hex, 1 to 191 bytes", () => {
    for (const good of ["00", "a2".repeat(191)]) assert.equal(ok(s.predictRequest, { ...base, credentialId: good }), true, good.slice(0, 8));
    for (const bad of ["", "A2", "abc", "zz", "a2".repeat(192), " a2", "a2 ", 12, null]) {
      assert.equal(ok(s.predictRequest, { ...base, credentialId: bad }), false, JSON.stringify(bad)?.slice(0, 20));
    }
  });

  it("publicKey: exactly 65 bytes, uncompressed, lowercase", () => {
    for (const bad of ["03" + "ab".repeat(64), "04" + "ab".repeat(63), "04" + "AB".repeat(64), "04" + "ab".repeat(65), ""]) {
      assert.equal(ok(s.predictRequest, { ...base, publicKey: bad }), false, bad.slice(0, 12));
    }
  });

  it("amount: positive integer string, at most Int64.max, nothing else", () => {
    const req = { from: contractAddress("a"), to: accountAddress("b"), idempotencyKey: "k1" };
    for (const good of ["1", "25000000", "9223372036854775807"]) assert.equal(ok(s.prepareRequest, { ...req, amount: good }), true, good);
    for (const bad of ["0", "-1", "01", "1.5", "1e3", " 1", "1 ", "+1", "0x10", "9223372036854775808", "99999999999999999999", "", 25000000, 1.5, null]) {
      assert.equal(ok(s.prepareRequest, { ...req, amount: bad }), false, JSON.stringify(bad));
    }
  });

  it("addresses: from must be a contract, to may be an account or a contract, checksums are verified", () => {
    const req = { amount: "1", idempotencyKey: "k1" };
    assert.equal(ok(s.prepareRequest, { ...req, from: contractAddress("a"), to: contractAddress("b") }), true);
    assert.equal(ok(s.prepareRequest, { ...req, from: contractAddress("a"), to: accountAddress("b") }), true);
    assert.equal(ok(s.prepareRequest, { ...req, from: accountAddress("a"), to: accountAddress("b") }), false, "from is an account");
    const corrupted = contractAddress("a").slice(0, -1) + (contractAddress("a").endsWith("A") ? "B" : "A");
    assert.equal(ok(s.prepareRequest, { ...req, from: corrupted, to: accountAddress("b") }), false, "bad checksum");
    assert.equal(ok(s.prepareRequest, { ...req, from: contractAddress("a"), to: "GABC" }), false, "short");
    assert.equal(ok(s.prepareRequest, { ...req, from: contractAddress("a"), to: contractAddress("b").toLowerCase() }), false, "lowercase");
    for (const bad of [12, null, {}, [], true]) {
      assert.equal(ok(s.prepareRequest, { ...req, from: bad, to: accountAddress("b") }), false, `from ${JSON.stringify(bad)}`);
      assert.equal(ok(s.prepareRequest, { ...req, from: contractAddress("a"), to: bad }), false, `to ${JSON.stringify(bad)}`);
    }
    assert.equal(ok(s.deployResponse, { address: 7, txHash: null }), false);
  });

  it("identifiers: 1 to 128 of [A-Za-z0-9._:-], first a letter or digit", () => {
    for (const good of ["a", "9", "2f6c1b0e-6b57-4c0e-9a0d-0c5f4a7f3d11", "prep_01HZX8Q4N0K2W7M3T5B9R6V1YC", "a.b:c_d-e", "x".repeat(128)]) {
      assert.equal(ok(s.statusParams, { preparedId: good }), true, good);
    }
    for (const bad of ["", ".", "..", ".hidden", "-x", "_x", ":x", "a b", "a/b", "a%2Fb", "a\n", "x".repeat(129), "é", "../etc"]) {
      assert.equal(ok(s.statusParams, { preparedId: bad }), false, JSON.stringify(bad));
    }
  });

  it("signatureExpirationLedger: an unsigned 32-bit integer", () => {
    const req = { preparedId: "p1", signedAuthEntryXdr: "AAAAAgAAAAE=" };
    for (const good of [0, 100, 4294967295]) assert.equal(ok(s.submitRequest, { ...req, signatureExpirationLedger: good }), true, String(good));
    for (const bad of [-1, 1.5, 4294967296, "100", null]) assert.equal(ok(s.submitRequest, { ...req, signatureExpirationLedger: bad }), false, JSON.stringify(bad));
  });

  it("signedAuthEntryXdr: base64 only, bounded", () => {
    const req = { preparedId: "p1", signatureExpirationLedger: 1 };
    assert.equal(ok(s.submitRequest, { ...req, signedAuthEntryXdr: "AAAAAgAAAAE=" }), true);
    for (const bad of ["", "AAA", "not base64!", "AAAA\nAAAA", "A".repeat(16_385), "AAAA=AAA"]) {
      assert.equal(ok(s.submitRequest, { ...req, signedAuthEntryXdr: bad }), false, bad.slice(0, 12));
    }
  });
});

describe("response fields", () => {
  it("deploy txHash may be null, but not an arbitrary string", () => {
    const a = contractAddress("a");
    assert.equal(ok(s.deployResponse, { address: a, txHash: null }), true);
    assert.equal(ok(s.deployResponse, { address: a, txHash: "abc" }), false);
    assert.equal(ok(s.deployResponse, { address: a }), false, "the key must be present");
  });

  it("status: the four states only", () => {
    for (const status of ["prepared", "pending", "success", "failed"]) assert.equal(ok(s.statusResponse, { preparedId: "p", status, txHash: null }), true, status);
    assert.equal(ok(s.statusResponse, { preparedId: "p", status: "done", txHash: null }), false);
  });
});
