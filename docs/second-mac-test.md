# Second Mac test

Goal: the downloaded app, not a build from this repository, runs on a Mac that has never seen Hiy, and two Macs can hiy each other through the hosted relay. Testnet only; use test money.

**You need:** a second Mac with Touch ID (Apple silicon, or an Intel Mac with a T2 chip), macOS 14 or later, the disk image (`.dmg`) and its `.sha256` from `docs/releasing.md`, and this Mac (the first one) with its wallet. Time: about 20 minutes.

Write down for each step: pass or fail, and what the screen said if it failed. Steps marked (UNVERIFIED) have never been run by anyone.

## A. Get the app on the second Mac

1. Download the disk image the way a tester would (from the GitHub release, or AirDrop it). In Terminal: `cd ~/Downloads && shasum -a 256 Hiy-0.1.1-mac.dmg` and compare with the `.sha256` file. They must match. (UNVERIFIED on a real download.)
2. Open the disk image, drag `Hiy` onto the Applications shortcut, open Hiy from Applications. macOS says it cannot verify Hiy. Expected. Close the message.
3. System Settings, Privacy & Security, scroll to Security, **Open Anyway**, confirm with Touch ID or the password, open Hiy again, click **Open**. (UNVERIFIED on this Mac's macOS version: the wording differs a little between 14 and 15.)
4. A Hiy icon appears in the menu bar (there is no Dock icon). Click it.

## B. A wallet on the second Mac

5. The first screen says "No sign-up. Just your Touch ID." Continue. Touch ID asks once to make the key. (UNVERIFIED with an ad hoc signed app on a Mac that is not this one.)
6. Give a name or skip. Choose a tag, for example `@second_mac`. It is accepted.
7. The balance shows test money after a moment (the faucet). It must not show `$0.00` forever; if it does, note the text under it.
8. Quit Hiy from the menu bar and open it again. The same wallet, name, tag and balance come back with no new wallet.

## C. Two Macs talking

9. On the first Mac: Hiy `@second_mac` $1 with a reason. Touch ID. On the second Mac the hiy shows within about 15 seconds and the balance goes up by $1.
10. On the second Mac: ask the first Mac's tag for $1. On the first Mac the ask appears; pay it. On the second Mac the ask turns paid.
11. On the first Mac: start a hiyve with `@second_mac`, share a bill of $4. On the second Mac the hiyve appears; pay the share. On the first Mac the honeycomb fills and the bill settles.
12. Voice note: on the second Mac hold the button while hiying the first Mac, say a few words. On the first Mac the note plays. (The microphone asks permission the first time.)

## D. hiy:// links

13. On the second Mac, in Terminal: `open "hiy://send?to=@<first Mac's tag>&amount=2&reason=link%20test"`. The Hiy popover opens on the amount sheet for that person with $2 and the reason filled in. **Nothing is sent** until you review and confirm with Touch ID. Cancel out.
14. `open "hiy://open"` just opens the popover. `open "hiy://send?to=nobodyhere"` opens the "who" screen. (System-wide registration of the scheme from `/Applications` is UNVERIFIED; on the build machine `open -a <app> "hiy://..."` works and plain `open "hiy://..."` did not, from a build folder.)

## E. Odd cases worth one try

15. Turn Wi-Fi off on the second Mac and hiy someone: the app says you are offline and sends when you are back; turn Wi-Fi on and check it goes out exactly once.
16. On the first Mac, if the relay has forgotten the wallet (the hosted database was reset), launch: the app registers itself again without asking for a new wallet and asks for Touch ID once to take the tag back. Never a second wallet.

## What to send back

The step number, pass or fail, the macOS version and Mac model of the second Mac, and for any failure a photo of the screen. Do not send keys, and there are none to send: the key never leaves the Mac.
