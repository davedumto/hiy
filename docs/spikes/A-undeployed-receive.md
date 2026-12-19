# Spike A: can an undeployed C address receive USDC?

Status: **answered, yes.** Date: 2026-12-19. Network: Stellar testnet only.
Settles: SPEC 3.2 step 6 ("the derived `C…` address can already receive USDC").

## Result

A SAC `transfer` from a funded G account to a `C…` address with **no contract deployed** succeeds,
and SAC `balance` returns exactly the amount sent. The recipient still has no contract afterwards.
This held on both USDC paths below, using a random 32-byte contract ID as the recipient.

## Run command

```sh
cd relay
npm install
npm run spike:a                 # tries Circle testnet USDC first, falls back to self-issued
SKIP_CIRCLE=1 npm run spike:a   # forces the self-issued fallback
```

Script: [`relay/scripts/spike-a-undeployed-receive.ts`](../../relay/scripts/spike-a-undeployed-receive.ts).
It creates fresh throwaway accounts every run, prints public keys only, and refuses to run if the
network passphrase is not testnet or the configured issuer is the SPEC 4.1 mainnet issuer.
Amounts are `bigint` base units (7 decimals); the integer formatting lives in
[`relay/src/usdc.ts`](../../relay/src/usdc.ts) with unit tests (`npm test`).

## Which USDC path was used

| Run | Asset path | Issuer |
|---|---|---|
| 1 (default) | **Circle testnet USDC**, bought with XLM on the testnet DEX | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| 2 (`SKIP_CIRCLE=1`) | **Self-issued test "USDC"**, SAC deployed by the script | `GC3RXGQ6AZ2MBBM2LKFS4SMPEOLNCKQGEEBDIZXQYMUEXYHBYBCDHH7W` |

### How the Circle testnet issuer was verified

- **Primary source:** Circle's contract-address page,
  <https://developers.circle.com/stablecoins/usdc-contract-addresses>, prints
  `USDC-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` in its "Stellar Testnet" row, and a
  different address (`GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`, the SPEC 4.1 one) in
  the mainnet table. The page was read by a web-fetch subagent as raw markdown, not by me directly.
- **On-chain cross-check (run 1):** the issuer account exists on testnet Horizon, its
  `home_domain` is `centre.io`, and it has 191,164 authorized holders for `USDC`. The DEX had enough
  liquidity to buy 1,000 USDC.
- **Negative result, unexplained:** the script also fetches `https://centre.io/.well-known/stellar.toml`
  and looks for the issuer. It did **not** find it (`tomlListsIssuer: false`). I did not investigate
  why (the toml may list only mainnet). The Circle docs page is the evidence I rely on.
- Circle's testnet SAC was already deployed on chain, so no deploy was needed on this path.
- The Circle faucet was **not** used: it is an interactive web form and I did not try to automate it.
  DEX purchase with friendbot XLM gave 1,000 testnet USDC without it.

The mainnet issuer from SPEC 4.1 is never used (the script asserts this).

## Run 1: Circle testnet USDC

| Step | Value |
|---|---|
| Holder (G) | `GCONYLBWARFSGXXI476M5EHH34BCODOFFLHA6Q7AHOCKXDA3BZJWGV2N` |
| Trustline tx | `4461d2023a4431fc528cd0e9e3c5db75487f2a651344710ff75561d74a9b375e` |
| DEX buy tx (XLM -> 1,000 USDC) | `42b89bbab8e441ad9cf63385081fb2c2ab7c0c87c8e3826ff3f072002589dd53` |
| SAC (already deployed) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Undeployed recipient (C) | `CCUKBPUOGXKEFYXWUOWK2F32S3F4URTGWIQG2NKUT4ATI4V56SKXISYJ` (no contract instance: confirmed before and after) |
| **SAC `transfer` G -> C, 10 USDC** | `0ff7249c388be3b7f3c575fe7a2c7c4ccefb17424a72095e784de268b111eca2` |
| Holder balance before / after | `10000000000` / `9900000000` base units |
| **`balance(C)` after** | `100000000` base units (= 10.0000000 USDC), exactly the amount sent |

## Run 2: self-issued USDC (fallback)

| Step | Value |
|---|---|
| Holder (G) | `GBNVTS2FSQ7L6544WGAYLA35BSWIDHZ7QHJSN6NYH2PVFFLJTXRBY237` |
| Issuer (G) | `GC3RXGQ6AZ2MBBM2LKFS4SMPEOLNCKQGEEBDIZXQYMUEXYHBYBCDHH7W` |
| Trustline tx | `01303f89678fc90104239a7228c89293dc286f866b845bc6be683060814ddeca` |
| Issue 1,000 USDC tx | `cdee50602cb8db9832e8585fcad961a777f301dff02e2c7363fe9df4eb0e90c9` |
| SAC deploy tx | `21921029e9afdb7d4c7e1c971bb9276b0eeeaa9cb4f1b71d8e2ed0564bcb5cae` |
| SAC | `CBZ5WFOX57D27CYFMAVR3TAYAOFWVGTHFDI6O52FAUNIGPC55KJLSGE5` |
| Undeployed recipient (C) | `CAAP46YIQDRLLUM3D7K7VNQBMGS2MXUQWZQQM6TY2HBUZPXIAPCFXUAI` |
| **SAC `transfer` G -> C, 10 USDC** | `32c1e5bfdb696ed49154e43f80521f0f0e88486cb9ab2fb57ff6425f65f1b1e8` |
| `balance(C)` after | `100000000` base units |

View any transaction at `https://stellar.expert/explorer/testnet/tx/<hash>`. Testnet is reset
periodically, so these hashes will stop resolving after a reset. Rerun the script to regenerate.

## What this does and does not prove

Proven: a classic-asset SAC accepts a `transfer` to a contract address that has no deployed
contract. No trustline is involved on the C side; the balance is held in the SAC's own contract data.

Not tested (and still unverified):

- **Deploying the account at that address afterwards and seeing the balance.** By design the balance is
  keyed by address inside the SAC, so it should be visible, but I did not deploy anything at the C address.
  The factory-derived address (Spike C, section 6) needs this check once the factory is deployed on testnet.
- **Moving the funds out** (needs the deployed account and a passkey-signed auth entry).
- **Transfers whose `from` is a C address.** Only G -> C was run.
- **Ledger TTL/archival** of the balance entry for an address that is never deployed or touched again.
- **A SAC deployed for the asset by someone else first** is handled (run 1), but the "SAC deploy" path
  was only exercised for a self-issued asset.
- The relay-as-source-account flow (override 2). Here the holder is both source and `from`.
