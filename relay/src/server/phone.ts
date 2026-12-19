/**
 * Phone verification for a drop that has no recipient yet (D-039): the sender gave a phone number when the drop was
 * created; whoever proves they hold that number gets an attestation for exactly one recipient address, which the
 * escrow contract checks. The relay verifies the phone; the contract enforces the rest.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { ChainGateway } from "./chain.js";
import { Attester, attestationValidUntil, type Attestation } from "./escrow.js";
import { ApiError } from "./errors.js";
import type { KeyedMutex } from "./mutex.js";
import type { OtpSender } from "./otp.js";
import type { PhoneStartRequest, PhoneVerifyRequest } from "./schemas.js";
import type { Store } from "./store.js";

export const CODE_VALIDITY_SECONDS = 600;
export const MAX_WRONG_ATTEMPTS = 5;
export const MAX_CODES_PER_HOUR = 3;
const HOUR_SECONDS = 3600;

export interface PhoneServiceDeps {
  store: Store;
  chain: ChainGateway;
  escrow: string;
  attester: Attester;
  otp: OtpSender;
  mutex: KeyedMutex;
  now: () => number;
  limitAccount: (key: string) => void;
  /** Overridable so tests know the code. */
  newCode?: () => string;
}

const defaultCode = (): string => randomInt(0, 1_000_000).toString().padStart(6, "0");
const hashCode = (dropId: string, code: string): string => createHash("sha256").update(`${dropId}:${code}`).digest("hex");

export class PhoneService {
  constructor(private readonly d: PhoneServiceDeps) {}

  private seconds(): number {
    return Math.floor(this.d.now() / 1000);
  }

  /**
   * Sends a code, but only for an open, unexpired phone drop whose number this is. Every other case answers the same,
   * so the endpoint cannot be used to find out which numbers have money waiting.
   */
  start(req: PhoneStartRequest): Promise<{ status: "sent" }> {
    this.d.limitAccount(`phone:${req.dropId}`);
    return this.d.mutex.run(`phone:${req.dropId}`, async () => {
      const drop = this.d.store.getDrop(req.dropId);
      const now = this.seconds();
      const eligible = drop !== undefined && drop.state === "open" && drop.recipient === null && drop.phone === req.phone && now < drop.expiresAt;
      if (eligible && this.d.store.countPhoneCodesSince(req.dropId, now - HOUR_SECONDS) < MAX_CODES_PER_HOUR) {
        const code = (this.d.newCode ?? defaultCode)();
        this.d.store.insertPhoneCode(req.dropId, hashCode(req.dropId, code), now + CODE_VALIDITY_SECONDS, now);
        await this.d.otp.send(req.phone, code);
      }
      return { status: "sent" as const };
    });
  }

  /** Checks the code and signs the attestation. Wrong code or wrong phone: the same generic refusal. */
  verify(req: PhoneVerifyRequest): Promise<Attestation> {
    this.d.limitAccount(`phone:${req.dropId}`);
    return this.d.mutex.run(`phone:${req.dropId}`, async () => {
      const denied = (): never => {
        throw new ApiError("policy_denied", "that code or phone number is not right for this drop");
      };
      const drop = this.d.store.getDrop(req.dropId);
      if (!drop || drop.recipient !== null || drop.phone !== req.phone) return denied();
      const now = this.seconds();
      if (now >= drop.expiresAt) throw new ApiError("expired", "the drop has expired; the sender gets the money back");
      if (drop.state !== "open") throw new ApiError("conflict", `the drop is already ${drop.state}`);

      const code = this.d.store.latestOpenPhoneCode(req.dropId);
      if (!code || code.expiresAt <= now) return denied();
      if (code.attempts >= MAX_WRONG_ATTEMPTS) throw new ApiError("rate_limited", "too many wrong codes; ask for a new code", { headers: { "Retry-After": "600" } });

      const given = Buffer.from(hashCode(req.dropId, req.code), "hex");
      const wanted = Buffer.from(code.codeHash, "hex");
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
        this.d.store.bumpPhoneAttempts(code.id);
        return denied();
      }

      // The contract is the truth about whether the drop can still be claimed.
      const onChain = await this.d.chain.readDrop(this.d.escrow, req.dropId);
      if (!onChain) throw new ApiError("not_found", "no such drop");
      if (onChain.state !== "open") throw new ApiError("conflict", `the drop is already ${onChain.state}`);
      if (now >= onChain.expiresAt) throw new ApiError("expired", "the drop has expired; the sender gets the money back");

      if (!this.d.store.usePhoneCode(code.id)) return denied();
      return this.d.attester.sign({
        op: req.op, escrow: this.d.escrow, dropId: req.dropId, recipient: req.recipient, validUntil: attestationValidUntil(now, onChain.expiresAt),
      });
    });
  }
}
