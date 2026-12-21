import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { DEPLOYMENTS_PATH, validateDeployments } from "./deployments.js";

const testnet = () => JSON.parse(readFileSync(DEPLOYMENTS_PATH, "utf8"));

test("the recorded testnet deployment validates as testnet", () => {
  assert.equal(validateDeployments(testnet()).network, "testnet");
});

test("a testnet record is refused as mainnet, and the other way round", () => {
  assert.throws(() => validateDeployments(testnet(), "mainnet"), /network must be mainnet/);
  const asMainnet = { ...testnet(), network: "mainnet" };
  assert.throws(() => validateDeployments(asMainnet), /network must be testnet/);
});

test("a mainnet record is valid without an escrow and refused with one", () => {
  const t = testnet();
  const { escrow, ...contracts } = t.contracts;
  assert.ok(escrow, "fixture: testnet has an escrow");
  const mainnet = { ...t, network: "mainnet", contracts };
  assert.equal(validateDeployments(mainnet, "mainnet").network, "mainnet");
  assert.throws(() => validateDeployments({ ...mainnet, contracts: { ...contracts, escrow } }, "mainnet"), /no claim escrow/);
});

test("a mismatched factory constructor hash is refused", () => {
  const t = testnet();
  t.contracts.accountFactory.constructorArgs.account_wasm_hash = "0".repeat(64);
  assert.throws(() => validateDeployments(t), /does not match/);
});
