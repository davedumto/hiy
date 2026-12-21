/**
 * The inbox on the Stellar network (D-125): a classic G account the relay controls, with a USDC trustline. It pays Linq's deposit
 * address with a classic payment and sends USDC to a Hiy wallet (a C address) with a transfer on the USDC token contract.
 *
 * Outcomes are sorted for the caller: an error that proves nothing was sent (the network refused the transaction, or it was
 * included and failed, which moves no funds) is `NotSent` and can be tried again. Anything else (a timeout, a lost answer) is a
 * plain error: the transaction may still land, so the service keeps its claim and raises an alert.
 */
import { Address, Asset, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { buildTx, classicUsdcBalance, type Network } from "../../stellar.js";
import { formatUnits } from "../../usdc.js";
import { callOperation, i128ScVal } from "../transfer.js";
import { NotSent, type InboxChain } from "./inbox.js";

export interface StellarInboxOptions {
  net: Network;
  /** The inbox account's key. Never printed, never logged. */
  key: Keypair;
  /** The canonical USDC asset of this network (code USDC and the issuer for that network). */
  usdc: Asset;
  /** The USDC token contract (SAC) of this network. */
  usdcSac: string;
  pollAttempts?: number;
}

export class StellarInbox implements InboxChain {
  readonly inboxAddress: string;
  private readonly o: StellarInboxOptions;

  constructor(o: StellarInboxOptions) {
    this.o = o;
    this.inboxAddress = o.key.publicKey();
  }

  inboxBalance(): Promise<bigint> {
    return classicUsdcBalance(this.o.net, this.inboxAddress, this.o.usdc);
  }

  async sendToWallet(to: string, amount: bigint): Promise<{ txHash: string }> {
    if (!to.startsWith("C")) throw new NotSent("a wallet is a C address");
    const { net, key } = this.o;
    let prepared;
    try {
      const op = callOperation(this.o.usdcSac, "transfer", [new Address(this.inboxAddress).toScVal(), new Address(to).toScVal(), i128ScVal(amount)]);
      prepared = await net.rpc.prepareTransaction(await buildTx(net, key, op)); // throws with the exact simulation error: nothing sent
    } catch (e) {
      throw new NotSent(`simulation failed: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`);
    }
    prepared.sign(key);
    const sent = await net.rpc.sendTransaction(prepared); // a network failure here is a plain error: it may have gone out
    if (sent.status === "ERROR") throw new NotSent("the network refused the transaction");
    const done = await net.rpc.pollTransaction(sent.hash, { attempts: this.o.pollAttempts ?? 60 });
    if (done.status === rpc.Api.GetTransactionStatus.SUCCESS) return { txHash: sent.hash };
    if (done.status === rpc.Api.GetTransactionStatus.FAILED) throw new NotSent(`the transaction ${sent.hash} failed on the network, so no funds moved`);
    throw new Error(`transaction ${sent.hash} was not confirmed in time`);
  }

  async sendToDeposit(to: string, amount: bigint): Promise<{ txHash: string }> {
    const { net, key } = this.o;
    if (!to.startsWith("G")) throw new NotSent("a deposit address is a G address");
    let tx;
    try {
      const account = await net.horizon.loadAccount(this.inboxAddress);
      tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: net.passphrase })
        .addOperation(Operation.payment({ destination: to, asset: this.o.usdc, amount: formatUnits(amount) }))
        .setTimeout(60)
        .build();
      tx.sign(key);
    } catch (e) {
      throw new NotSent(`could not build the payment: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    }
    try {
      return { txHash: (await net.horizon.submitTransaction(tx)).hash };
    } catch (e) {
      // Horizon answers a rejected transaction with result codes: it was not applied. Anything else is a doubt.
      const codes = (e as { response?: { data?: { extras?: { result_codes?: unknown } } } }).response?.data?.extras?.result_codes;
      if (codes !== undefined) throw new NotSent(`the network rejected the payment: ${JSON.stringify(codes).slice(0, 200)}`);
      throw e;
    }
  }
}
