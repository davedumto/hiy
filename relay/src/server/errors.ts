/** The API's error vocabulary (docs/relay-v1.md). */

export type ErrorCode =
  | "invalid_request"
  | "too_large"
  | "attestation_required"
  | "session_required"
  | "policy_denied"
  | "not_found"
  | "conflict"
  | "expired"
  | "entry_mismatch"
  | "expired_signature"
  | "simulation_failed"
  | "transaction_failed"
  | "rate_limited"
  | "network_error"
  | "unavailable"
  | "internal";

export const HTTP_STATUS: Record<ErrorCode, number> = {
  invalid_request: 400,
  too_large: 413,
  attestation_required: 401,
  session_required: 401,
  policy_denied: 403,
  not_found: 404,
  conflict: 409,
  expired: 410,
  entry_mismatch: 422,
  expired_signature: 422,
  simulation_failed: 422,
  transaction_failed: 422,
  rate_limited: 429,
  network_error: 502,
  unavailable: 503,
  internal: 500,
};

/** A failure the API reports to the client. `cause` is the decoded Soroban diagnostic, if there is one. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly causeText: string | undefined;
  readonly headers: Record<string, string>;

  constructor(code: ErrorCode, message: string, options: { cause?: string; headers?: Record<string, string> } = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.causeText = options.cause;
    this.headers = options.headers ?? {};
  }

  get status(): number {
    return HTTP_STATUS[this.code];
  }

  toBody(): { error: { code: ErrorCode; message: string; cause?: string } } {
    return { error: { code: this.code, message: this.message, ...(this.causeText ? { cause: this.causeText } : {}) } };
  }
}
