/** `/v1/hiys/prepare`, `/v1/hiys/submit` and `GET /v1/hiys/:preparedId`: the SAC `transfer` strategy over the shared service. */
import type { SponsorshipLog } from "./claims.js";
import type { ChainGateway } from "./chain.js";
import type { ExpectedInvocation, Policy } from "./policy.js";
import { PreparedCallService, type CallStrategy, type PreparedServiceDeps } from "./prepared.js";
import type { DirectHiyView, PrepareRequest } from "./schemas.js";

export type { PrepareView, StatusView } from "./prepared.js";
export type HiyServiceDeps = PreparedServiceDeps & { sponsor?: SponsorshipLog };

export class HiyStrategy implements CallStrategy<PrepareRequest> {
  readonly kinds = ["hiy"] as const;

  constructor(private readonly chain: ChainGateway, private readonly policy: Policy, private readonly sponsor?: SponsorshipLog) {}

  account = (req: PrepareRequest): string => req.from;
  kindOf = (): string => "hiy";
  hashParts = (req: PrepareRequest): string[] => (req.reason === undefined ? [req.from, req.to, req.amount] : [req.from, req.to, req.amount, req.reason]);
  precheck = async (): Promise<void> => undefined;
  describe = (req: PrepareRequest): { from: string; to: string; amount: bigint; params: string | null } => ({
    from: req.from, to: req.to, amount: BigInt(req.amount), params: req.reason === undefined ? null : JSON.stringify({ reason: req.reason }),
  });
  record = (req: PrepareRequest): Promise<{ entryXdr: string; latestLedger: number }> => this.chain.recordTransfer(this.transfer(req));
  expected = (req: PrepareRequest): ExpectedInvocation => ({ call: this.policy.transferCall(this.transfer(req)) });
  fromRecord = (t: { from: string; to: string; amount: bigint; idempotencyKey: string }): PrepareRequest & { amount: string } => ({
    from: t.from, to: t.to, amount: t.amount.toString(), idempotencyKey: t.idempotencyKey,
  });
  send: CallStrategy<PrepareRequest>["send"] = (req, signedEntryXdr, onSent) => this.chain.submitTransfer(this.transfer(req), signedEntryXdr, onSent);

  finished: NonNullable<CallStrategy<PrepareRequest>["finished"]> = (t, _outcome, txHash) => this.sponsor?.record("hiy", t.from, null, txHash);

  private transfer = (req: PrepareRequest): { from: string; to: string; amount: bigint } => ({ from: req.from, to: req.to, amount: BigInt(req.amount) });
}

const LIST_LIMIT = 200;

export class HiyService extends PreparedCallService<PrepareRequest> {
  constructor(d: HiyServiceDeps) {
    super(d, new HiyStrategy(d.chain, d.policy, d.sponsor));
  }

  /** The direct hiys this account sent or received, newest first. Only sent ones (pending or settled) are listed. */
  list(account: string): DirectHiyView[] {
    return this.d.store.listDirectHiys(account, LIST_LIMIT).map((t) => ({
      preparedId: t.preparedId, idempotencyKey: t.idempotencyKey, from: t.from, to: t.to, amount: t.amount.toString(), reason: reasonOf(t.params),
      state: t.state === "success" ? "success" : "pending", txHash: t.txHash, createdAt: t.createdAt,
    }));
  }
}

function reasonOf(params: string | null | undefined): string {
  if (!params) return "";
  try {
    const value = (JSON.parse(params) as { reason?: unknown }).reason;
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}
