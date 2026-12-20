# Real-browser test script (Claude in Chrome)

The founder's decision (D-112): no Playwright and no browser downloads. Automated tests run in Node only. Everything
that needs a real browser is a numbered script here, run in the founder's own Chrome with Claude in Chrome.

How to read it:

- Each step gives the exact URL, what to click, and what must happen.
- **[FOUNDER]** marks a step only the founder can do: Touch ID, the password manager, a second browser or a second device.
  Claude in Chrome stops there and asks.
- A Part is **green** when its Node tests pass and its section below is written. A real-browser result is
  **UNVERIFIED** until the founder's Chrome run reports it, and the report block says so.
- Results are recorded in the table at the end of each section, with the date and Chrome version.

The site is `https://hiy-passkey.vercel.app`. The relay is `https://relay-production-46f25af5.up.railway.app`. Testnet only.

## Part A: shared core

There is no screen in Part A, so there is no real-browser step yet. What runs now, in Node:

| # | Command | Expected |
|---|---------|----------|
| A.1 | `cd shared/core && npm test` | every test passes; the last line before the summary reads `vector assertions byte-equal in shared/core: N/N` |
| A.2 | `cd shared/core && npm run typecheck` | no output |
| A.3 | `cd relay && npm run lint:copy` | copy, glossary, key, sync, spray all `0` |

What only a real browser can prove, and where it is scheduled:

| # | Check | Where it runs |
|---|-------|---------------|
| A.4 | The same vector file reproduces inside Chrome (the web build uses `Uint8Array` and `crypto.subtle`, not Node) | Part C, step C.9 (a self-check page that runs the vectors in the page and shows `N/N`) |
| A.5 | A real passkey assertion (DER signature from Touch ID) converts to the 64-byte low-S form the chain accepts | Part C, steps C.4 to C.6 (the first hiy from the web) |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| not run | | A.4, A.5 | UNVERIFIED |
