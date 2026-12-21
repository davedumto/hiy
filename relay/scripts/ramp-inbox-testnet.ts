/**
 * Runs the ramp inbox on testnet with a throwaway inbox and a mock partner (D-125). Testnet only; no Linq, no real money.
 * It shows every hop with its transaction hash: an off-ramp paid to a "deposit address", a failed off-ramp refunded to a wallet,
 * a late deposit returned, an on-ramp delivered to a wallet, the caps, and the 15-minute alert.
 *
 * Usage:  npm run ramp:inbox:testnet
 * Reads the relay account's secret from the gitignored relay/.env (to pay out test USDC) and never prints it.
 */
import { randomBytes } from "node:crypto";
import { Address, Keypair, Operation, StrKey } from "@stellar/stellar-sdk";
import { circleTestnetUsdc, classicUsdcBalance, connect, ensureTrustline, friendbotFund, loadEnv, relayKeypair, sacBalance, submitClassic } from "../src/stellar.js";
import { formatUnits, parseUnits } from "../src/usdc.js";
import { Store } from "../src/server/store.js";
import { INBOX_ALERT_AFTER_SECONDS, OFFRAMP_WINDOW_SECONDS, RampService } from "../src/server/ramp/inbox.js";
import { RampLimitError } from "../src/server/ramp/limits.js";
import { MockRampProvider } from "../src/server/ramp/mock.js";
import { StellarInbox } from "../src/server/ramp/stellarInbox.js";

loadEnv();
const net = connect();
if (net.passphrase !== "Test SDF Network ; September 2015") throw new Error("testnet only");
const relay = relayKeypair();
const usdc = circleTestnetUsdc();
const sac = usdc.contractId(net.passphrase);
const ONE = parseUnits("1");

const inboxKey = Keypair.random();
const linqDeposit = Keypair.random(); // plays Linq's deposit address
const wallet = StrKey.encodeContract(randomBytes(32)); // a C address that never got deployed: it can still hold USDC (spike A)

let offset = 0; // seconds the service clock runs ahead of the real one, to cross the window and the alert time
const now = (): number => Math.floor(Date.now() / 1000) + offset;
const alerts: string[] = [];
const pay = (from: Keypair, to: string, amount: bigint): Promise<string> => submitClassic(net, from, Operation.payment({ destination: to, asset: usdc, amount: formatUnits(amount) }));
const walletBalance = (): Promise<bigint> => sacBalance(net, sac, new Address(wallet), relay);
const step = (text: string): void => console.log(`\n== ${text}`);
const show = (label: string, value: unknown): void => console.log(`   ${label}: ${typeof value === "bigint" ? formatUnits(value) : String(value)}`);

// Setup: two accounts with a USDC trustline, the inbox funded with nothing (each step pays in what it needs).
step("setup (testnet accounts, USDC trustlines)");
await Promise.all([friendbotFund(net, inboxKey.publicKey()), friendbotFund(net, linqDeposit.publicKey())]);
await ensureTrustline(net, inboxKey, usdc);
await ensureTrustline(net, linqDeposit, usdc);
const relayUsdc = await classicUsdcBalance(net, relay.publicKey(), usdc);
if (relayUsdc < 6n * ONE) throw new Error("the relay account needs at least 6 test USDC to run this");
show("inbox", inboxKey.publicKey());
show("deposit address (plays Linq)", linqDeposit.publicKey());
show("wallet (plays the person's C address)", wallet);

const store = new Store(":memory:");
const provider = new MockRampProvider({ depositAddress: linqDeposit.publicKey() });
const chain = new StellarInbox({ net, key: inboxKey, usdc, usdcSac: sac });
const service = new RampService({ store: store.ramp(), provider, chain, limits: { perOrderMax: 5n * ONE, perDayMax: 20n * ONE }, now, alert: (m) => alerts.push(m) });
const hops = (id: string): void => { for (const h of store.ramp().hops(id)) console.log(`   hop ${h.hop}${h.txHash === null ? "" : ` tx ${h.txHash}`}${h.amountUnits === null ? "" : ` ${formatUnits(h.amountUnits)} USDC`}${h.detail === null ? "" : ` (${h.detail})`}`); };
const bank = { bankCode: "033", accountNumber: "1234567890" };

// 1. Off-ramp, the happy path.
step("1. off-ramp: the person's money reaches the inbox, the inbox pays Linq's deposit address");
const a = (await service.startOfframp({ account: wallet, amountUnits: ONE, ...bank, clientKey: "t1" })).order;
console.log("   user's hiy to the inbox (stood in for by a payment from the relay account): tx", await pay(relay, inboxKey.publicKey(), ONE));
show("deposit result", await service.userDeposited(a.id));
provider.setStatus(a.providerOrderId!, "disbursed");
await service.reconcile();
provider.setStatus(a.providerOrderId!, "Settled in treasury");
await service.reconcile();
hops(a.id);
show("state", store.ramp().get(a.id)!.state);
show("inbox balance", await chain.inboxBalance());
show("deposit address balance", await classicUsdcBalance(net, linqDeposit.publicKey(), usdc));

// 2. Off-ramp that fails at the bank: Linq sweeps the deposit back to the refund address (the inbox), which sends it on.
step("2. off-ramp fails at the bank: the refund comes to the inbox and goes on to the wallet");
const b = (await service.startOfframp({ account: wallet, amountUnits: ONE, ...bank, clientKey: "t2" })).order;
await pay(relay, inboxKey.publicKey(), ONE);
await service.userDeposited(b.id);
provider.setStatus(b.providerOrderId!, "failed");
await service.reconcile();
console.log("   Linq's refund to the refund address (stood in for by a payment from its deposit address): tx", await pay(linqDeposit, inboxKey.publicKey(), ONE));
const before = await walletBalance();
await service.reconcile();
hops(b.id);
show("state", store.ramp().get(b.id)!.state);
show("wallet gained", (await walletBalance()) - before);

// 3. A deposit that arrives after the window is returned.
step("3. the deposit comes too late: the inbox does not pay Linq, and sends the money back");
const c = (await service.startOfframp({ account: wallet, amountUnits: ONE, ...bank, clientKey: "t3" })).order;
await pay(relay, inboxKey.publicKey(), ONE);
offset += OFFRAMP_WINDOW_SECONDS;
show("deposit result", await service.userDeposited(c.id));
provider.setStatus(c.providerOrderId!, "timeout: no deposit received");
const before3 = await walletBalance();
await service.reconcile();
hops(c.id);
show("state", store.ramp().get(c.id)!.state);
show("wallet gained", (await walletBalance()) - before3);

// 4. On-ramp: Linq delivers to the inbox, the inbox sends it on.
step("4. on-ramp: Linq delivers to the inbox, the inbox sends it to the wallet");
const d = await service.startOnramp({ account: wallet, customerRef: "founder", amountUnits: ONE, clientKey: "t4" });
provider.setStatus(d.providerOrderId!, "completed");
console.log("   Linq's delivery to the inbox (stood in for by a payment from the relay account): tx", await pay(relay, inboxKey.publicKey(), ONE));
const before4 = await walletBalance();
await service.reconcile();
hops(d.id);
show("wallet gained", (await walletBalance()) - before4);

// 5. The caps.
step("5. the caps (D-123): $5 an order");
try { await service.startOfframp({ account: wallet, amountUnits: 6n * ONE, ...bank, clientKey: "t5" }); show("result", "NOT REFUSED"); } catch (e) { show("result", e instanceof RampLimitError ? `refused (${e.limit})` : String(e)); }

// 6. The 15-minute alert.
step("6. money left in the inbox for 15 minutes raises an alert");
await pay(relay, inboxKey.publicKey(), ONE);
show("first look", JSON.stringify((({ alerted, heldSince }) => ({ alerted, heldSince }))(await service.checkInbox())));
offset += INBOX_ALERT_AFTER_SECONDS;
show("fifteen minutes later", JSON.stringify((({ alerted }) => ({ alerted }))(await service.checkInbox())));
show("alerts raised", alerts.length);
console.log("   alert text:", alerts.at(-1));

// Clean up: send what is left in the inbox back to the relay account.
step("cleanup");
console.log("   inbox -> relay: tx", await pay(inboxKey, relay.publicKey(), await chain.inboxBalance()));
show("inbox balance", await chain.inboxBalance());
show("inbox funds seen as held", JSON.stringify((({ alerted }) => ({ alerted }))(await service.checkInbox())));
