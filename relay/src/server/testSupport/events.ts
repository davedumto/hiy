/** Test-only: diagnostic events shaped like the ones the RPC returns. */
import { xdr } from "@stellar/stellar-sdk";

export function diagnosticEvent(topics: xdr.ScVal[], data: xdr.ScVal): xdr.DiagnosticEvent {
  return new xdr.DiagnosticEvent({
    inSuccessfulContractCall: false,
    event: new xdr.ContractEvent({
      ext: xdr.ExtensionPoint.v0(),
      contractId: null,
      type: xdr.ContractEventType.diagnostic,
      body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
    }),
  });
}

const sym = (s: string): xdr.ScVal => xdr.ScVal.scvSymbol(s);

export const callEvent = (fn: string): xdr.DiagnosticEvent => diagnosticEvent([sym("fn_call"), xdr.ScVal.scvBytes(Buffer.alloc(32)), sym(fn)], xdr.ScVal.scvVoid());
export const returnEvent = (fn: string): xdr.DiagnosticEvent => diagnosticEvent([sym("fn_return"), sym(fn)], xdr.ScVal.scvVoid());
/** The event a contract error leaves: topics `error`, `Error(Contract, #code)`; data is the message. */
export const contractErrorEvent = (code: number, message = "escalating Ok(ScErrorType::Contract) frame-exit to Err"): xdr.DiagnosticEvent =>
  diagnosticEvent([sym("error"), xdr.ScVal.scvError(xdr.ScError.sceContract(code))], xdr.ScVal.scvString(message));
