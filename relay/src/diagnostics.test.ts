import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xdr } from "@stellar/stellar-sdk";
import { annotate, describeEvents, describeTransactionResult, explainSimulationFailure, shorten } from "./diagnostics.js";
import { callEvent, contractErrorEvent, diagnosticEvent, returnEvent } from "./server/testSupport/events.js";

describe("annotate", () => {
  it("names known OpenZeppelin errors and leaves unknown codes alone", () => {
    assert.equal(annotate("Error(Contract, #3114)"), "Error(Contract, #3114) [ChallengeInvalid]");
    assert.equal(annotate("Error(Contract, #9999)"), "Error(Contract, #9999)");
    assert.equal(annotate("Error(Auth, InvalidAction)"), "Error(Auth, InvalidAction)");
  });
  it("names every occurrence", () => {
    assert.equal(annotate("Error(Contract, #3116) then Error(Contract, #3117)"), "Error(Contract, #3116) [PresentBitNotSet] then Error(Contract, #3117) [VerifiedBitNotSet]");
  });
});

describe("describeEvents", () => {
  it("shows calls and returns by function name and errors in full", () => {
    const text = describeEvents([callEvent("__check_auth"), contractErrorEvent(3114), returnEvent("__check_auth")]);
    assert.deepEqual(text.split("\n"), [
      "call __check_auth",
      '"error", Error(Contract, #3114) => "escalating Ok(ScErrorType::Contract) frame-exit to Err"',
      "return __check_auth",
    ]);
  });
  it("is empty for no events", () => {
    assert.equal(describeEvents(undefined), "");
    assert.equal(describeEvents([]), "");
  });
});

describe("explainSimulationFailure", () => {
  it("combines a bare headline with the contract error found in the events", () => {
    const cause = explainSimulationFailure("HostError: Error(Auth, InvalidAction)", [callEvent("__check_auth"), contractErrorEvent(3114)]);
    assert.match(cause, /^HostError: Error\(Auth, InvalidAction\)/);
    assert.match(cause, /Error\(Contract, #3114\) \[ChallengeInvalid\]/);
  });

  it("keeps the host's own words about a high-S signature, which the headline does not contain", () => {
    const high = diagnosticEvent([xdr.ScVal.scvSymbol("error"), xdr.ScVal.scvError(xdr.ScError.sceContract(1))], xdr.ScVal.scvString("signature s is not normalized to low form"));
    const cause = explainSimulationFailure("HostError: Error(Auth, InvalidAction)", [callEvent("__check_auth"), high]);
    assert.match(cause, /not normalized to low form/);
  });

  it("reduces a failed signature check to the host's phrase, without the VM trap noise", () => {
    const events = [
      callEvent("__check_auth"),
      diagnosticEvent([xdr.ScVal.scvSymbol("error"), xdr.ScVal.scvError(xdr.ScError.sceContract(2))], xdr.ScVal.scvString("failed secp256r1 verification")),
      diagnosticEvent([xdr.ScVal.scvSymbol("error"), xdr.ScVal.scvError(xdr.ScError.sceContract(2))], xdr.ScVal.scvString("escalating error to VM trap from failed host function call: verify_sig_ecdsa_secp256r1")),
    ];
    assert.equal(explainSimulationFailure("HostError: Error(Auth, InvalidAction)", events), "HostError: Error(Auth, InvalidAction) | Error(Contract, #2) | failed secp256r1 verification");
  });

  it("falls back to the error events when nothing in the headline is more specific", () => {
    const cause = explainSimulationFailure("HostError: Error(Value, InvalidInput)", [callEvent("transfer"), contractErrorEvent(13, "trustline entry is missing"), returnEvent("transfer")]);
    assert.match(cause, /trustline entry is missing/);
    assert.doesNotMatch(cause, /call transfer|return transfer/);
  });

  it("is bounded", () => {
    const cause = explainSimulationFailure("x".repeat(5000), []);
    assert.ok(cause.length <= 800, String(cause.length));
  });

  it("works with no events at all", () => {
    assert.equal(explainSimulationFailure("RPC says no", undefined), "RPC says no");
  });
});

describe("shorten", () => {
  it("keeps the headline and collects each contract error once", () => {
    assert.equal(shorten("headline\nError(Contract, #3114) [ChallengeInvalid]\nError(Contract, #3114) [ChallengeInvalid]"), "headline | Error(Contract, #3114) [ChallengeInvalid]");
  });
});

describe("describeTransactionResult", () => {
  const opTrapped = xdr.OperationResult.opInner(xdr.OperationResultTr.invokeHostFunction(xdr.InvokeHostFunctionResult.invokeHostFunctionTrapped()));
  const result = (r: xdr.TransactionResultResult): xdr.TransactionResult =>
    new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("100"), result: r, ext: xdr.TransactionResultExt.fromXDR(Buffer.from([0, 0, 0, 0])) });

  it("names a failed host function", () => {
    assert.equal(describeTransactionResult(result(xdr.TransactionResultResult.txFailed([opTrapped]))), "txFailed [invokeHostFunction: invokeHostFunctionTrapped]");
  });
  it("names a transaction-level failure", () => {
    assert.equal(describeTransactionResult(result(xdr.TransactionResultResult.txBadSeq())), "txBadSeq");
    assert.equal(describeTransactionResult(result(xdr.TransactionResultResult.txInsufficientFee())), "txInsufficientFee");
  });
  it("names an operation that failed outside the host function", () => {
    assert.equal(describeTransactionResult(result(xdr.TransactionResultResult.txFailed([xdr.OperationResult.opBadAuth()]))), "txFailed [opBadAuth]");
  });
});
