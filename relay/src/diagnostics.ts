/**
 * Turning Soroban failures into readable text.
 *
 * The RPC's `simulation.error` is usually only a headline such as `Error(Auth, InvalidAction)`. The
 * real cause is in the diagnostic events, which this module decodes. Shared by the relay's error
 * responses (`cause`) and the e2e script.
 */
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { jsonReplacer } from "./stellar.js";

/** OZ stellar-contracts v0.8.0 error codes (verifiers/webauthn.rs, smart_account/mod.rs). */
export const OZ_ERRORS: Record<number, string> = {
  3000: "ContextRuleNotFound",
  3002: "UnvalidatedContext",
  3003: "ExternalVerificationFailed",
  3016: "UnauthorizedSigner",
  3110: "SignaturePayloadInvalid",
  3111: "ClientDataTooLong",
  3112: "JsonParseError",
  3113: "TypeFieldInvalid",
  3114: "ChallengeInvalid",
  3115: "AuthDataFormatInvalid",
  3116: "PresentBitNotSet",
  3117: "VerifiedBitNotSet",
  3118: "BackupEligibilityAndStateNotSet",
  3119: "KeyDataInvalid",
};

/** Replace `Error(Contract, #N)` with the OZ error name. The full text is kept for matching. */
export function annotate(error: string): string {
  return error.replace(/Error\(Contract, #(\d+)\)/g, (m, n: string) => {
    const name = OZ_ERRORS[Number(n)];
    return name ? `${m} [${name}]` : m;
  });
}

/** A readable form of an ScVal from a diagnostic event. Errors become `Error(Contract, #N)`. */
export function describeScVal(v: xdr.ScVal): string {
  try {
    const native = scValToNative(v) as unknown;
    if (v.type === "scvError" && native && typeof native === "object") {
      const e = native as { type: string; code: number | string };
      return e.type === "contract" ? `Error(Contract, #${e.code})` : `Error(${e.type}, ${e.code})`;
    }
    return JSON.stringify(native, jsonReplacer);
  } catch {
    return `<${v.type}>`;
  }
}

/**
 * Diagnostic events of a simulation, one compact line each. Calls and returns show the function name
 * only (their arguments are large); error events show everything.
 */
export function describeEvents(events: xdr.DiagnosticEvent[] | undefined): string {
  const lines: string[] = [];
  const name = (v: xdr.ScVal | undefined): string => (v ? String(scValToNative(v)) : "");
  for (const ev of events ?? []) {
    const body = ev.event.body;
    if (body.type !== "v0") continue;
    const { topics, data } = body.v0;
    const kind = name(topics[0]);
    // Measured on testnet: fn_call topics are [fn_call, contract id, function]; fn_return are [fn_return, function].
    if (kind === "fn_call") lines.push(`call ${name(topics[2])}`);
    else if (kind === "fn_return") lines.push(`return ${name(topics[1])}`);
    else lines.push(`${topics.map(describeScVal).join(", ")} => ${describeScVal(data)}`.slice(0, 400));
  }
  return lines.join("\n");
}

const HOST_MESSAGES = /not normalized to low form|failed \w+ verification|signature verification failed|invalid ECDSA[^"\]]*/gi;
const NAMED_CONTRACT_ERROR = /Error\(Contract, #\d+\) \[\w+\]/;

/** One line: the headline, plus every contract error and trap message found anywhere in the text. */
export function shorten(error: string): string {
  const headline = error.split("\n")[0] ?? error;
  const contractErrors = [...new Set(error.match(/Error\(Contract, #\d+\)(?: \[\w+\])?/g) ?? [])];
  const hostMessages = [...new Set(error.match(HOST_MESSAGES) ?? [])];
  return [headline, ...contractErrors, ...hostMessages].join(" | ").slice(0, 500);
}

const MAX_CAUSE_LENGTH = 800;

/**
 * The `cause` of a failed simulation, for an API error body: the headline, the named contract errors
 * and the host messages. When none of those names the problem (an unnamed contract error, or only the
 * headline), the first error events are added, because they carry the host's own message.
 */
export function explainSimulationFailure(headline: string, events: xdr.DiagnosticEvent[] | undefined): string {
  const eventLines = describeEvents(events);
  const summary = shorten(annotate(`${headline}\n${eventLines}`));
  if (NAMED_CONTRACT_ERROR.test(summary) || new RegExp(HOST_MESSAGES.source, "i").test(summary)) return summary.slice(0, MAX_CAUSE_LENGTH);
  const errorLines = eventLines
    .split("\n")
    .filter((line) => line && !line.startsWith("call ") && !line.startsWith("return "))
    .slice(0, 3);
  return [summary, ...errorLines].join(" | ").slice(0, MAX_CAUSE_LENGTH);
}

/**
 * A transaction result as text: `txFailed [invokeHostFunction: invokeHostFunctionTrapped]`.
 * Falls back to the base64 XDR if the shape is not what this SDK version produces.
 */
export function describeTransactionResult(result: xdr.TransactionResult): string {
  try {
    const r = result.result;
    if (r.type !== "txFailed") return r.type;
    const ops = r.results.map((op) => {
      if (op.type !== "opInner") return op.type;
      const tr = op.tr;
      const detail = tr.type === "invokeHostFunction" ? tr.invokeHostFunctionResult.type : undefined;
      return detail ? `${tr.type}: ${detail}` : tr.type;
    });
    return `txFailed [${ops.join(", ")}]`;
  } catch {
    return `transaction result ${result.toXDR("base64")}`;
  }
}
