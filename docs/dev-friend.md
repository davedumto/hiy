# The dev friend: a second person for hand-testing

A script that acts as one more Hiy user against the hosted relay, so one person with one Mac can try sending, asking, hiyves and bills with someone on the other side. It is a test tool for the testnet only. The wallet is a software passkey kept in `relay/data/dev-friend.json` (git-ignored, mode 0600); losing it loses 50 test dollars.

Run from `relay/` with the hosted address (see `docs/ops/hosting.md`) and `relay/.env` present (the script funds the wallet from the relay account and reads balances; it prints no key):

    export HIY_RELAY_URL=https://relay-production-46f25af5.up.railway.app
    npm run dev:friend -- setup            # once: wallet, 50 test USDC, tag @hiy_friend
    npm run dev:friend -- status           # address, tag, balance

What the friend can do to you, and what you do back:

| You want to try | Friend command | Then in the Mac app |
|---|---|---|
| Receive a hiy | `send @yourtag 2 "for lunch"` (or the address) | It appears in the conversation with `@hiy_friend`; your balance goes up |
| Pay an ask | `ask @yourtag 3 "dinner"` | The ask shows; pay it |
| Ask the friend | none | Ask `@hiy_friend`, then `pay-asks`; your ask turns paid |
| Hiy the friend | none | Hiy `@hiy_friend` |
| A hiyve with a bill | `hiyve "Flat 4B" @yourtag`, then `bill <hiyveId> 6 "Groceries"` | The hiyve appears; pay your share |
| Friend pays your bill | none | Start a hiyve with `@hiy_friend`, share a bill, then `pay-shares` |

`@yourtag` needs your tag on this relay; until it is reserved, use your address. `DEV_FRIEND_FILE=data/other.json` keeps a second friend.

Verified on 2026-12-20 against the hosted relay (two friends): setup, retag, send, ask, pay-asks, hiyve, bill, pay-shares.

`retag <tag>` changes the friend's tag (once every 30 days).
