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
| A.5 | A real passkey assertion (DER signature from Face ID, Touch ID or a fingerprint) converts to the 64-byte low-S form the chain accepts | Part C, steps C.4 and C.5 (the relay checks the signature that reserves the tag); the first hiy is Part D |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| not run | | A.4, A.5 | UNVERIFIED |

## Part B: landing page and invite pages

Open each URL in a fresh tab. **Lighthouse (B.9) needs the founder**: DevTools, Lighthouse tab, Mobile, categories Performance and Accessibility.

| # | URL | Do | Expected |
|---|-----|----|----------|
| B.1 | `https://hiy-passkey.vercel.app/` | Look at the first screen | Headline "Your money in dollars, moving between your people." Honey line "Hiy me $20." Two buttons: "Open Hiy on the web", "Get Hiy for Mac". A phone picture of a chat with Tobi: "You hiy'd Tobi $20.00", "Tobi hiy'd you $5.00", a voice note, and two floating chips. |
| B.2 | same | Scroll | "Works where you are" pills; "Everything you do with money, in a chat" with six cards; "How it works" with three numbered steps; "Bills are easier together" in a dark panel with a honeycomb (five ticked honey cells filling one by one, two dashed) and "Sweet. Everyone's in."; "Questions" with four rows that open and close, and the "Honest about where we are" note; a closing band "Hiy me $20."; then the footer "Testnet only. Ramps are in test mode." and "Hiy. Living the Hiylife." |
| B.3 | same | Click "Open Hiy on the web" (header or hero) | Goes to `/app`, the web app (Part C) |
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

## Part C: the web app (onboarding, recovery, installing)

`https://hiy-passkey.vercel.app/app`. Testnet only. **[FOUNDER]** marks a step only a person can do: Face ID, Touch ID, a fingerprint, a second browser or phone. Use a tab you do not mind losing; step C.7 clears its storage.

Automated, in Node (run first, no browser): `ops/dev/check.sh` (web tests include the onboarding flow, recovery, the relay client, the balance cache, the service worker in a sandbox, the screens' words, and the self-check run against the vectors). Relay: `cd relay && npm test`.

| # | URL | Do | Expected |
|---|-----|----|----------|
| C.1 | `/app` (fresh profile, or after C.7) | Look | "No sign-up. Just your Face ID or fingerprint." Two buttons: "Get Hiy" and "I already have a Hiy". Nothing is created until you tap. |
| C.2 | `/app?invite=tag:tobi` | Look, then check the address bar | Above the headline: "@tobi invited you to Hiy". The address bar now reads `/app` (the invite is kept in memory, not in the address or history). |
| C.3 | `/app` | **[FOUNDER]** Tap "Get Hiy", approve with Face ID or fingerprint | "Setting up your Hiy", then "What should friends call you?". No second prompt. |
| C.4 | same | Type a name, Continue. Type a tag, tap "Get @your_tag", approve | A second prompt (this one signs the tag request); then the home screen: your balance, "Your tag is @your_tag". Try a taken tag (`dumto`): "@dumto is taken. Try @dumto1?". Try `ab`: "Use 3 to 20 letters, numbers or underscores." (no prompt appears). |
| C.5 | `https://relay-production-46f25af5.up.railway.app/v1/tags/your_tag` | Open | `{"tag":"your_tag","address":"C..."}`: the relay accepted the signature the passkey made (this proves the DER to low-S conversion, A.5). |
| C.6 | `/app` | Reload | Straight to home, no questions. Balance shows `$0.00` or a real amount (never blank). |
| C.7 | `/app` | DevTools, Application, Storage, "Clear site data" (leave passkeys alone), reload | The welcome screen again: this browser forgot, the passkey did not. |
| C.8 | same | **[FOUNDER]** Tap "I already have a Hiy", choose your passkey | "Finding your Hiy", then straight to home with the same tag and address as C.6. No new wallet: check that C.5's address is unchanged. If you tap "Get Hiy" here instead you would make a second wallet; that is by design, never automatic. |
| C.9 | `/selfcheck` | Open | `Self-check: N/N` with N equal on both sides (26 in Node today). Any `FAILED` line names the step. |
| C.10 | `/app`, DevTools Network, throttle to Offline, reload | Look | The app still opens from the kept copy; "You're offline"; the balance is the last one with "Last known balance · As of ..." and never `$0.00` unless it really was. Turn the network back on: the notice goes and the balance refreshes within 15 seconds. |
| C.11 | DevTools, Application, Manifest and Service Workers | Look | Manifest "Hiy", start `/app`, standalone, three icons, no warnings; service worker `/sw.js` activated. Chrome's address bar (desktop) or menu shows Install. |
| C.12 | `/app` on a **phone** | **[FOUNDER]** Open, Add to Home Screen, open it from there | Opens full screen with no browser bar. On iPhone: Safari, Share, Add to Home Screen. Note whether the passkey prompt works from the installed app (it may not on every iOS version; record what happens). |
| C.13 | a second browser (Safari or Firefox) or a phone | **[FOUNDER]** `/app`, "I already have a Hiy" | Offers the passkey if it syncs (iCloud Keychain, Google Password Manager); otherwise says "No passkey" in the browser's own prompt. If it finds it: same address. Record what happened. |
| C.14 | any `/app` state, DevTools Console | Reload | No errors and no blocked-by-CSP messages. |
| C.15 | `/app` in a private window | **[FOUNDER]** Try "Get Hiy" | Works or says why in the browser's own words; if storage cannot be saved, "Couldn't save your Hiy" with "Try again". Record which. |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| 2026-12-20 | Claude in Chrome (founder's Chrome), live site | C.1, C.2 (welcome, invite line, address cleaned), C.9 (26/26), C.11 (service worker activated, manifest "Hiy"), C.14 (no console errors), and a call to the relay from the page (CORS allowed, 404 for an unknown passkey id) | seen: pass |
| not run | | C.3 to C.8, C.10, C.12, C.13, C.15 (need a passkey prompt, a phone or a second browser) | UNVERIFIED |


## Part D: hiys, asks and voice notes

Design page (no passkey needed): `/design?screen=list|thread|thread-asks|thread-voice|sheet|sheet-ask|sheet-voice|sheet-over|success|offline|balance-stale|unlock`, sample data only. Resize the window under 900 px for the phone shape (one column, like the menu bar popover) and over it for the desktop shape (two panes, like the expanded window).

Other person for every step: the dev friend `@hiy_friend` (the founder's Mac, or a second profile).

| # | URL | Do | Expected |
|---|-----|----|----------|
| D.1 | `/design?screen=thread-asks` at 1400 px, then 420 px | Look | 1400: faces left, thread right. 420: one column; the balance and faces, no thread until a face is tapped. |
| D.2 | `/app` after C.6 | Look | Balance header (honey outline, "Test mode" badge), a "Turn on asks and voice notes" card, a find box, "Hiys" list. Nothing asked of the passkey yet. |
| D.3 | `/app` | Type `hiy_friend`, Find | Their thread opens with "Hiy" and "Ask". Unknown tag: "No one has @...". |
| D.4 | same | Tap Hiy, type 0.10 (keypad on a phone, keyboard on a desktop), add a note, tap "Hiy with Face ID or fingerprint". **[FOUNDER: Face ID / fingerprint]** | Prompt, then a wave and chime, "You hiy'd hiy_friend $0.10", and a card in the thread; the friend's Mac shows it. Note the transaction in Details. |
| D.5 | same | Type more than your balance | "Not enough in your Hiy", button off. |
| D.6 | same | Tap Ask, type 1, "Ask hiy_friend". **[FOUNDER: one prompt the first time, to turn on the day's session]** | "Asked hiy_friend for $1.00"; an ask card "Waiting for hiy_friend"; no chime. Cancel ask works. |
| D.7 | friend's Mac | Ask you for $2 | Within 8 s an ask card appears; "Hiy $2.00" pays it, "Decline" says "You said no". |
| D.8 | Safari (iPhone or Mac) | Hiy sheet, hold "Hold to add a voice note", let go | Chip "Voice note · 0:0N" with ×. Send; the friend plays it on the Mac. **[FOUNDER: microphone permission]** |
| D.9 | Chrome (desktop) | Same | "This browser can't record a voice note yet. Safari on iPhone and Mac can." (Chrome records webm; the relay takes only m4a.) |
| D.10 | friend's Mac | Send you a hiy with a voice note | A card with a play button; tap, it plays. |
| D.11 | DevTools Network offline | Send a hiy | "You're offline. Hiys send when you're back." Nothing sent. |
| D.12 | system "Reduce motion" on | Send a hiy | No ring animation movement; the chime still plays unless "Sounds off" in the gear menu. |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| 2026-12-20 | Claude in Chrome, local static export | D.1 (desktop shape only; the window would not go narrower than 500 px), sheet rendering | looks right |
| not run | | D.2 to D.12 (passkey, microphone, second person) | UNVERIFIED |

## Part E: hiyves and bills

Design page: `/design?screen=hiyve|hiyve-new|bill-sheet|picker` (sample data).

| # | URL | Do | Expected |
|---|-----|----|----------|
| E.1 | `/app`, after turning on asks and voice notes (D.6) | Look at the bottom of the list | "Start a hiyve · Pay a bill together." (only after the day's session is on). |
| E.2 | same | Tap it, name it, add `hiy_friend` by @tag, "Open the hiyve". **[FOUNDER: Face ID if the session is not on yet]** | The hiyve opens: a honeycomb of 2 cells, "2 in the hiyve", "Share a bill". Unknown tag: "No one has @..."; your own tag: "That's your own Hiy". |
| E.3 | same | Share a bill: "Internet", 10, who shares: the friend ticked, "I'm sharing it too" ticked, Share it | A bill card: $10.00, honeycomb of the people who owe, "$0.00 of $5.00 settled" (the share of everyone who owes; your own share is yours to settle with yourself). |
| E.4 | friend's Mac | Open the hiyve, "Pay my $5.00" | Within 8 s the web shows the friend's cell turn honey, "$5.00 of $5.00 settled", and "Sweet. Everyone's in." Honey appears only once the relay has the transaction. |
| E.5 | friend's Mac | Create a hiyve with you and a bill | Within 8 s it appears in your list; "Pay my $N" opens a locked amount sheet; **[FOUNDER: Face ID]** pay; the card shows "Paid ✓" and both Macs and web show your cell honey. |
| E.6 | inside a hiyve | Hiy or Ask | "Who in {name}?" lists the other members only; choosing one opens the amount sheet. |
| E.7 | `/h/<a hiyve id you are in>`, "Continue on the web" | Open | After the passkey and the day's session, that hiyve opens. A hiyve you are not in: "You're not in this hiyve yet. Ask whoever made it to add your @tag." |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| not run | | E.1 to E.7 (passkey, second person) | UNVERIFIED |

## Part F: money screens (test mode)

Design page: `/design?screen=receive|receive-got|cash-out` (sample data).

| # | URL | Do | Expected |
|---|-----|----|----------|
| F.1 | `/app` | Look at the balance card | A small "Test mode" badge on the card, and two buttons: "Add money" and "Cash out". |
| F.2 | same | Tap "Add money" | A sheet "Receive". First the gold warning "Test network only. Don't send real money here. It can't be recovered." Then "Your wallet address", the address, a QR code, "Copy address", "Get test money". |
| F.3 | same | Tap "Copy address", paste it somewhere | Button says "Copied"; the pasted text is your `C…` address (56 characters). |
| F.4 | same, phone camera or another phone's QR reader | Point it at the QR code | It reads the same address. **[FOUNDER: needs a phone]** |
| F.5 | same | Tap "Get test money" (once per wallet, needs the relay's faucet on) | "Getting test money…", then "$100.00 added to your Hiy." (the amount the relay sends); the balance rises within one refresh. A second wallet or an already-funded one: "Test money isn't available right now." and the button stays. |
| F.6 | same | Close, tap "Cash out" | Sheet "Cash out" with a "Test mode" pill and "Cash out runs in test mode here. No bank is connected and no real money moves." |
| F.7 | same | Gear menu → "Receive" | The same Receive sheet. |
| F.8 | the Mac app (after a rebuild) | Open Add money; look at the main balance card | The warning above the address, same words; "Test mode" badge on the balance card. **[FOUNDER: rebuild and run]** |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| not run | | F.1 to F.8 | UNVERIFIED (Node tests cover the state, the markup and the QR encoder; the QR was read back by macOS's reader) |

## Part G: install, offline, headers

| # | URL | Do | Expected |
|---|-----|----|----------|
| G.1 | `/app` in Chrome (desktop) | DevTools, Application, Manifest | Name "Hiy", start URL `/app`, display standalone, theme and background `#000000`, three icons (192, 512, maskable 512), no warnings. |
| G.2 | same | Application, Service Workers | `sw.js` activated and running; Cache Storage has `hiy-shell-v1` with `/app`. |
| G.3 | same | Address bar install icon, Install | Hiy opens in its own window without the address bar. |
| G.4 | same, signed in | DevTools, Network, Offline, reload | The app opens from the kept copy; the balance is the last one with "Last known balance · As of …" (never `$0.00`); "You're offline". |
| G.5 | same | Network tab, click the `app` document, Response Headers | `Content-Security-Policy` contains `script-src 'self' 'sha256-…'` and **not** `wasm-unsafe-eval`; `img-src 'self' data:`; `connect-src 'self' https://relay-production-46f25af5.up.railway.app`. |
| G.6 | `/` (landing) | same | `script-src 'self' 'wasm-unsafe-eval' 'sha256-…'` (it needs it for the 3D models). |
| G.7 | `/@dumto` (invite) | same | Same strict policy as `/app`. |
| G.8 | `/app` | Console | No "Refused to ..." Content Security Policy errors while signing in, sending, and playing a voice note. **[FOUNDER: passkey, microphone]** |

| Date | Chrome | Steps | Result |
|------|--------|-------|--------|
| not run | | G.1 to G.8 | UNVERIFIED. The headers are checked from the files by Node tests (`test/csp.routes.test.ts`) and, after the deploy, with `curl -I` (see the report). |
