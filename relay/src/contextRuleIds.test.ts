import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultContextRuleIds } from "./smartAccount.js";
import { contractAddress } from "./server/testSupport/fakeChain.js";
import { invocation } from "./server/testSupport/entries.js";

const leaf = () => invocation(contractAddress("usdc"), "transfer", []);

describe("defaultContextRuleIds", () => {
  it("is one rule id per authorization context: the root and every sub-invocation (OZ error 3014 otherwise)", () => {
    assert.deepEqual(defaultContextRuleIds(leaf()), [0]);
    assert.deepEqual(defaultContextRuleIds(invocation(contractAddress("escrow"), "create_claim", [], [leaf()])), [0, 0]);
    assert.deepEqual(defaultContextRuleIds(invocation(contractAddress("escrow"), "create_claim", [], [leaf(), leaf()])), [0, 0, 0]);
    assert.deepEqual(defaultContextRuleIds(invocation(contractAddress("a"), "f", [], [invocation(contractAddress("b"), "g", [], [leaf()])])), [0, 0, 0]);
  });
});
