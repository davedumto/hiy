/**
 * App Attest gate (SPEC 4.4). A STUB: real attestation is not implemented yet.
 *
 * - `HIY_DEV_SKIP_ATTEST=true` outside production: every request is accepted and a warning is logged
 *   for each one.
 * - Otherwise every request is rejected with 401 `attestation_required`. There is no way to pass.
 * - In production the gate always rejects, whatever the flag says, and `buildApp` refuses to start
 *   with the flag set.
 */
import { ApiError } from "./errors.js";

export interface AttestOptions {
  nodeEnv: "development" | "test" | "production";
  skip: boolean;
  /** The clock, for tests. */
  now?: () => number;
}

export interface AttestLogger {
  warn(obj: object, msg: string): void;
}

export type AttestGuard = (log: AttestLogger, request: { method: string; url: string }) => void;

export function createAttestGuard({ nodeEnv, skip, now: clock = Date.now }: AttestOptions): AttestGuard {
  const mayBypass = skip && nodeEnv !== "production"; // evaluated here, once, from the same two inputs
  let lastWarned: number | undefined;
  return (log, request) => {
    if (mayBypass) {
      // One warning a minute is enough to see in the logs that the bypass is on; one per request buries everything else.
      const now = clock();
      if (lastWarned === undefined || now - lastWarned >= 60_000) {
        lastWarned = now;
        log.warn({ method: request.method, url: request.url }, "App Attest SKIPPED (HIY_DEV_SKIP_ATTEST=true); never use this setting in production");
      }
      return;
    }
    throw new ApiError("attestation_required", "App Attest is required for this request");
  };
}
