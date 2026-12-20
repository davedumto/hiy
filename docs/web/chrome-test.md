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
| A.3 | `cd relay && npm run lint:copy` | every line of the report ends in `0` |

What only a real browser can prove, and where it is scheduled:

| # | Check | Where it runs |
|---|-------|---------------|
| A.4 | The same vector file reproduces inside Chrome (the web build uses `Uint8Array` and `crypto.subtle`, not Node) | Part C, step C.9 (a self-check page that runs the vectors in the page and shows `N/N`) |
| A.5 | A real passkey assertion (DER signature from Touch ID) converts to the 64-byte low-S form the chain accepts | Part C, steps C.4 to C.6 (the first hiy from the web) |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| not run | | A.4, A.5 | UNVERIFIED |

## Part B: landing page and invite pages

Open each URL in a fresh tab. **Lighthouse (B.9) needs the founder**: DevTools, Lighthouse tab, Mobile, categories Performance and Accessibility.

| # | URL | Do | Expected |
|---|-----|----|----------|
| B.1 | `https://hiy-passkey.vercel.app/` | Look at the first screen | Headline "Your money in dollars, moving between your people." Honey line "Hiy me $20." Two buttons: "Open Hiy on the web", "Get Hiy for Mac". A phone picture of a chat with Tobi: "You hiy'd Tobi $20.00", "Tobi hiy'd you $5.00", a voice note, and two floating chips. |
| B.2 | same | Scroll | "Works where you are" pills; "Everything you do with money, in a chat" with six cards; "How it works" with three numbered steps; "Bills are easier together" in a dark panel with a honeycomb (five ticked honey cells filling one by one, two dashed) and "Sweet. Everyone's in."; "Questions" with four rows that open and close, and the "Honest about where we are" note; a closing band "Hiy me $20."; then the footer "Testnet only. Ramps are in test mode." and "Hiy. Living the Hiylife." |
| B.3 | same | Click "Open Hiy on the web" (header or hero) | Goes to `/app`: "Hiy on the web is on its way" and a "Back to the front page" button (until Part C) |
| B.4 | same | Click "Get Hiy for Mac" | Opens `https://github.com/davedumto/hiy/releases/latest`, the newest release with the DMG |
| B.5 | same, narrow window (about 390 wide) | Resize, or open DevTools device mode | One column, no sideways scroll, every button at least 44 high |
| B.6 | same | Press Tab once, then Enter | A "Skip to content" link appears, and Enter jumps to the main content; every focused item shows a honey ring |
| B.7 | `https://hiy-passkey.vercel.app/@Tobi` | Read the page | "@tobi invited you to Hiy" (the tag is lower-cased), tab title the same; "Continue on the web" links to `/app?invite=tag:tobi`; "Open in Hiy for Mac" links to `hiy://send?to=@tobi`. **[FOUNDER]** with Hiy for Mac installed, click it: Chrome asks to open Hiy and the amount sheet opens filled with @tobi. |
| B.8 | `https://hiy-passkey.vercel.app/h/0123456789abcdef`, then `/h/nope`, then `/@ab` | Read each | First: "You're invited to a hiyve" with the same two buttons. The other two: "This link doesn't look right" and "Open Hiy on the web". |
| B.9 | `/` | **[FOUNDER]** DevTools, Lighthouse, Mobile, Performance and Accessibility | Both at least 90. Record the numbers. |
| B.10 | Paste `https://hiy-passkey.vercel.app/` into a chat or a link-preview checker | | A preview with the dark card, the headline, "Hiy me $20." and the honeycomb (image `/og.png`, 1200 by 630) |
| B.11 | `/.well-known/apple-app-site-association` | Open | JSON naming `Y4W9MM8549.app.hiy.mac` and `.ios` (unchanged) |
| B.12 | any page, DevTools Console | Reload | No errors, no blocked-by-CSP messages |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| 2026-12-20 | Claude in Chrome (founder's Chrome), local build and live site | B.1 (first screen, local), B.7 (live `/@Tobi` text and both link targets) | seen: pass. All other steps UNVERIFIED. |
