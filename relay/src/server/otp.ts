/**
 * Delivery of the phone code. There is no SMS provider yet (docs/relay-v2-claims.md): the only sender that exists is a
 * development one that appends the code to a local file. It is a MOCK, it is refused in production, and the file lives
 * under the git-ignored `data/` directory.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface OtpSender {
  /** Delivers `code` to `phone` (E.164). Must not throw for an unreachable number: the API answers the same either way. */
  send(phone: string, code: string): Promise<void>;
}

export class DevFileOtpSender implements OtpSender {
  constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  async send(phone: string, code: string): Promise<void> {
    appendFileSync(this.path, `${JSON.stringify({ at: new Date().toISOString(), phone, code })}\n`, { mode: 0o600 });
  }
}

/** The one rule that must hold wherever the config came from: production never uses the development sender. */
export function assertDevOtpAllowed(nodeEnv: string, devOtp: boolean): void {
  if (nodeEnv === "production" && devOtp) throw new Error("HIY_DEV_OTP=true is not allowed when NODE_ENV=production");
}
