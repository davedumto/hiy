# Hiy web: test on a real phone

Nothing below has been run yet. Every result is **UNVERIFIED** until you fill in the table at the end.
You need: an iPhone with Face ID or Touch ID and iCloud Keychain on, an Android phone with a screen lock and Google Password Manager on, and (for the second-person steps) the Hiy Mac app signed in as `@hiy_friend` or any other tag.
Address: `https://hiy-passkey.vercel.app/app`. Everything is the test network; no real money.

## A. iPhone (Safari, then the Home Screen)

| # | Do | Expected |
|---|----|----------|
| A.1 | Open the address in **Safari** (not Chrome). | The Hiy page loads. First time: "Make your Hiy" (or sign in). |
| A.2 | Choose a tag, make your Hiy. Face ID asks. | A passkey is created; the app opens with your tag, "Test mode" badge, balance. No "$0.00" before the balance has loaded (a grey bar, then the number). |
| A.3 | Share button, **Add to Home Screen**, Add. | A Hiy icon on the Home Screen. |
| A.4 | Open Hiy from the Home Screen. | It opens full screen, no Safari bars. A Home Screen app keeps its own storage on iPhone, so it may ask you to sign in once with your passkey (Face ID); after that it opens signed in. Note which happened. |
| A.5 | Tap **Add money**. | A sheet "Receive": the gold line "Test network only. Don't send real money here. It can't be recovered." first, then the address, a QR code, Copy address, Get test money. |
| A.6 | Tap **Get test money** (once). | "Getting test money…", then "$100.00 added to your Hiy."; the balance rises. |
| A.7 | Point the **other phone's camera** at the QR code. | It reads your address (`C…`, 56 characters). |
| A.8 | Find `@hiy_friend`, Hiy $1. Face ID asks. | "Hiy'd" confirmation with the ring; the amount leaves your balance; the Mac shows it within 10 seconds. |
| A.9 | Hold "Hold to add a voice note" on the Hiy sheet, speak, let go. Allow the microphone. | A chip "Voice note · 0:0N". Send; the friend can play it. |
| A.10 | Have the friend hiy you $1 from the Mac, with the app open. | Within 10 seconds: a chime and a card "…hiy'd you". |
| A.11 | Put the phone in **Airplane mode**, close Hiy fully, open it again. | It opens. The balance shows the last number with "Last known balance · As of …". **Never "$0.00".** "You're offline" shows. Sending says "You're offline. Hiys send when you're back." |
| A.12 | Airplane mode off. | Within 10 seconds the balance updates and the "last known" line goes away. |
| A.13 | Ask the friend for a hiyve invite link; open it on the phone. | The invite page offers "Continue on the web"; after sign-in the hiyve opens (only if you are a member). |

## B. Android (Chrome)

| # | Do | Expected |
|---|----|----------|
| B.1 | Open the address in **Chrome**. | The Hiy page loads. |
| B.2 | Make your Hiy. The screen lock or fingerprint asks. | A passkey is created in Google Password Manager; the app opens. |
| B.3 | Menu, **Install app** (or "Add to Home screen"). | An installed Hiy icon. Opening it is full screen (no address bar). |
| B.4 | Repeat A.5 to A.8 and A.10 to A.12. | Same results as on iPhone. |
| B.5 | Hold the voice button. | "This browser can't record a voice note yet. Safari on iPhone and Mac can." (Chrome records webm; the relay takes m4a. Playing a note from a friend still works.) |
| B.6 | Open the app, switch to another app for a minute, come back. | The lists refresh at once on return. |

## C. Both: look and security

| # | Do | Expected |
|---|----|----------|
| C.1 | Rotate the phone, or open on a tablet / wide window. | At 900 px and wider: two panes (people on the left, the thread on the right). Phone width: one column, full screen. |
| C.2 | Turn on the system's **Reduce motion**. | No movement in the success ring or sheets. |
| C.3 | On a computer, open `/app` with DevTools, Network, the page's response headers. | `Content-Security-Policy` has `script-src 'self' 'sha256-…'` and **no** `wasm-unsafe-eval`, no `blob:` in `script-src`. The landing page `/` has `wasm-unsafe-eval` (it needs it for the 3D models). |

## D. Push notifications

Not built (D-119). Do not test. Hiy shows new hiys and asks by checking every 8 seconds while it is open.

## Results (fill in)

| Date | Device and browser | Steps | Result |
|------|--------------------|-------|--------|
| | iPhone (model, iOS), Safari + Home Screen | A.1 to A.13 | UNVERIFIED |
| | Android (model), Chrome | B.1 to B.6 | UNVERIFIED |
