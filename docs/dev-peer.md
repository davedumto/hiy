# The dev peer: a second person for hand-testing

A script that acts as one more Hiy user against the hosted relay, so one person with one Mac can try sending, asking, hiyves and bills with someone on the other side. It is a test tool for the testnet only. The wallet is a software passkey kept in `relay/data/dev-peer.json` (git-ignored, mode 0600); losing it loses 50 test dollars.

Run from `relay/` with the hosted address (see `docs/ops/hosting.md`) and `relay/.env` present (the script funds the wallet from the relay account and reads balances; it prints no key):

    export HIY_RELAY_URL=https://relay-production-46f25af5.up.railway.app
    npm run dev:peer -- setup            # once: wallet, 50 test USDC, tag @hiy_peer
    npm run dev:peer -- status           # address, tag, balance

What the peer can do to you, and what you do back:

| You want to try | Peer command | Then in the Mac app |
|---|---|---|
| Receive a hiy | `send @yourtag 2 "for lunch"` (or the address) | It appears in the conversation with `@hiy_peer`; your balance goes up |
| Pay an ask | `ask @yourtag 3 "dinner"` | The ask shows; pay it |
| Ask the peer | none | Ask `@hiy_peer`, then `pay-asks`; your ask turns paid |
| Hiy the peer | none | Hiy `@hiy_peer` |
| A hiyve with a bill | `hiyve "Flat 4B" @yourtag`, then `bill <hiyveId> 6 "Groceries"` | The hiyve appears; pay your share |
| Peer pays your bill | none | Start a hiyve with `@hiy_peer`, share a bill, then `pay-shares` |

`@yourtag` needs your tag on this relay; until it is reserved, use your address. `DEV_PEER_FILE=data/other.json` keeps a second peer.

Verified on 2026-12-20 against the hosted relay (two peers): setup, send, ask, pay-asks, hiyve, bill, pay-shares.
