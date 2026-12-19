# UI components

Every component that was added for the payment-first Mac app (D-083), with its purpose, states and tokens. Tokens are from `Resources/colors.json` through `Theme` (`Theme.Text`, `Theme.Surface`, `Theme.Action`, `Theme.Size`, `Theme.Radius`) except where a line says otherwise. A component is listed in the same change that adds it. Screens are in `docs/design/screens/`.

Source: `ios/Packages/HiyKit/Sources/HiyMacUI/Views/` unless a path is given.

## BalanceHeader

`Views/BalanceHeader.swift`. The balance, always on screen (D-080).

- **Purpose:** show "Your Hiy" and the amount, with "Add money" and "Cash out" beside it in the full style.
- **Styles:** *full* (the large block at the top of the window's sidebar, and on a new wallet's home and the Your Hiy screen) and *compact* (a pill, 32 points tall, above every screen of the menu bar dropdown; the same pill is the "BalanceHeader compact pill").
- **States (from `BalanceView`):** skeleton (first read; a grey bar that pulses, still with Reduce Motion); value; value with "Updating..." (a read in progress keeps the last amount); stale with "As of {time}" (a failed read keeps the last confirmed amount); unavailable (a failed first read: "Couldn't read your balance", no amount); hidden (four dots; tap to show, remembered across launches).
- **Movement:** a rise tints the amount honey for about a second and the digits roll; a fall rolls only. Neither animates with Reduce Motion.
- **Tokens:** `Theme.Text.primary`, `.tertiary`, `.timeLabel`; `Theme.Surface.fill2`, `.fill3`; `Theme.Action.primaryButtonBackground` and `Text`; `Theme.Size.amountLarge` (70%), `.body`, `.small`; `Theme.Accent.honey` (defined in `Theme.swift`, because the design canvas has no honey token yet).
- **Accessibility:** one element; label "Your Hiy"; value the amount or four dots; hint "Tap to hide" or "Tap to show".

## ThreadActionButton

`Views/ThreadViews.swift`. The two actions in a thread's header: Hiy (filled, `primaryButtonBackground`) and Ask (outlined, `fill3`). Both are as wide as their text (never squeezed by the name). 34 points tall. States: normal, pressed (system).

## ConversationHeader

`Views/ThreadViews.swift`. Back chevron (popover only), the face, the name, `@tag` (or the conversation's own subtitle), Hiy and Ask, the expand or collapse control. Tokens: `Theme.Size.screenTitle`, `.body`; `Theme.Text.primary`, `.secondary`.

## ConversationRow (sidebar)

`Views/RootViews.swift`. Face, name, time, and one plain line of preview in `Theme.Text.secondary`, no capsule. A hiy shows in the card's words: "You hiy'd Tobi $12.00", "Tobi hiy'd you $12.00", "$12.00 is waiting for Tobi". Selected: `Theme.Surface.fill2` behind the row.

## HiyCardView (hiy card)

`Views/ThreadViews.swift`. Amount largest (`Theme.Size.amountCard`), the sentence under it, the note, then a footer with the status chip and the time, then Details. States: sending, sent, failed (with Retry), incoming (Accept and Decline), incoming failed, working, accepted, received, declined, waiting (with the refund countdown, or "waiting for {name}" for a person not on Hiy), refunding, not accepted, expired. Sent cards use `Theme.Surface.bubbleMine`, received `fill2`. Radius `Theme.Radius.hiyCard`.

## StatusChip

`Views/ThreadViews.swift`. A capsule (`Theme.Surface.fill3`, `Theme.Text.secondary`, `Theme.Size.small + 1`) with the state in words. Wraps to two lines.

## CardDetails

`Views/ThreadViews.swift`. "Details" under a card; opens to the other side's account and the transaction hash in monospace, selectable. Shown only when the card has either. Closed by default. This is where chain words are allowed (D-053).

## AmountSheet

`Views/SendViews.swift`. One sheet for a hiy: Cancel, "Hiy {name}", the amount in `AmountText`, a line (free, or what is wrong), "What's it for?", the keypad, and "Hiy with Touch ID". Typing digits, point and delete works as well as the keypad. Return confirms, Escape cancels. States: empty (button disabled), valid, not enough money, to yourself, cannot receive, offline note. The amount and the person are always on the sheet, even when the balance is hidden. The balance pill is above it.

## Composer (note bar)

`Views/ThreadViews.swift`. A one-line capsule (`fill2`, 40 points) with "Add a note"; "Send" appears once there is text. Plain notes are secondary (D-073).

## TestMoneyRow

`Views/OtherViews.swift`. On "Receive from outside Hiy": "Get test money" (once per wallet, D-064). States: not asked, asking, received ("{amount} added to your Hiy."), unavailable (can be tried again).

## TagStepView and AddressChangeView

`Views/TagViews.swift`. The tag step after onboarding (reserve, skip, errors) and the block shown when a person's tag points at a new wallet (D-064).

## ChoosePayeeView

`Views/SendViews.swift`. Faces first, then an exact `@tag` or a full phone number. The paste field is debug-only.

## Test mode label

`Views/OtherViews.swift` (`InfoScreen`). A pill, `Theme.Surface.fill3` with `Theme.Accent.honey` text, on the Cash out screen: "Test mode" (D-069).

## AskCardView (ask card)

`Views/ThreadViews.swift`. An ask in a thread (D-077): the amount first, then "You asked {name}" or "{name} asked you", the note, the state and the time.

- **Look:** the plain card fill (`Theme.Surface.fill2`), not the filled "mine" fill a hiy card has: an ask moves no money, so it is quieter. No wave and no chime anywhere in the ask path.
- **States:** open as asker ("Waiting for {name}" chip and a "Cancel ask" text button); open as payer (`PrimaryButton` "Hiy {amount}" and `SecondaryButton` "Decline"); working (a spinner while cancel or decline runs); paid ("Paid"); declined ("{name} said no" / "You said no"); cancelled ("You took it back" / "{name} took it back"). A failed cancel or decline shows its reason under the chips in `Theme.Action.destructiveText`; a cancelled Touch ID shows nothing.
- **Tokens:** as `HiyCardView` (`Theme.Size.amountCard`, `.body`, `.small`; `Theme.Text.primary`, `.timeLabel`; `Theme.Radius.hiyCard`).
- **Accessibility:** one combined element.
- **Screens:** `popover-thread-asks`, `window-thread-asks`.

## ModePicker (Hiy / Ask)

`Views/SendViews.swift`. Two segments in a capsule at the top of the amount sheet. The chosen one is filled (`primaryButtonBackground`), the other plain (`Theme.Text.secondary`). Hidden while an ask is being paid (the sheet is then fixed to the ask). Trait `isSelected` on the chosen segment.

## AmountSheet (ask modes)

`Views/SendViews.swift`. The same sheet as a hiy, in two more forms. **Ask mode:** title "Ask", the picker, "Ask {name}" pill, no fee line, the button "Ask {name}" (no Touch ID on this button: a session opens once a day, see D-078). **Paying an ask:** the amount is the ask's and the keypad is gone, the note starts as the ask's note, the button is "Hiy with Touch ID". Screens: `popover-amount-sheet-ask`, `popover-pay-ask`.

## VoiceButton (hold to record)

`Views/SendViews.swift`. Shown on the amount sheet in hiy mode when the recipient is on Hiy (`flow.canAttachVoice`). Hold (a zero-distance drag) to record, let go to keep the clip. **States:** idle (a pill "Hold to add a voice note"); recording (the pill turns filled with "Recording... let go to stop"); ready (a chip: waveform glyph, "Voice note · 0:14", the clip's waveform, a remove ×); failed (the reason in `Theme.Action.destructiveText`: microphone off, too short, could not record). Letting go early, or closing the sheet, cancels cleanly. **Tokens:** as the note bar. **Accessibility:** the chip is one element; the × is labelled "Remove voice note". **Screens:** `popover-amount-sheet-voice-idle`, `-recording`, `-ready`.

## VoiceNoteBubble / VoiceNoteCard (play with waveform)

`Views/ThreadViews.swift`. A play button, a waveform (`WaveformPeaks.count` bars) and the length. Playing fills the bars left to right (a `TimelineView`, no animation when Reduce Motion is on) and the button becomes a square stop. A note this Mac recorded draws its real waveform; one it has not heard yet draws a plain one until it is played (the file is fetched once, then kept). `VoiceNoteCard` is the same control inside a hiy card (`HiyCard.voice`). One note plays at a time. Failures say "Couldn't play that voice note." **Accessibility:** "Play voice note" / "Stop voice note"; the card is labelled "Voice note, {duration}". **Screens:** `popover-thread-voice`.


## HoneycombView (a hiyve's people)

`Views/HoneycombView.swift`, layout in `HoneycombLayout` (`Logic/Hiyves.swift`, pure and tested). 2 to 12 pointy hexagons that touch like a honeycomb: a pair or a trio in one row, up to six in two rows of three, then rows of four (`rowCounts`, the longer rows first; rows sit in the gaps of the row above). **Cell states:** *member* (the person's own avatar colour, a hiyve with no bill), *owes* (empty cell, honey rim, name's first letter in `Theme.Text.primary`), *paid* (filled `Theme.Accent.honey`, letter in `Theme.Text.onTint`; the one who paid the bill counts as paid). **Motion:** a cell springs when it changes state, and when a bill settles the whole comb pulses once. With Reduce Motion on, nothing moves and the colours just change. **Accessibility:** one element, "{count} people, {paid} paid". **Screens:** `popover-hiyve-two`, `popover-hiyve-bill-five`, `window-hiyve-bill-twelve-settled`.

## HiyveMembersCard

`Views/HiyveViews.swift`. The first card of a hiyve's thread: the honeycomb of everyone in it, "{n} members" and a "Share a bill" `SecondaryButton`. Once the hiyve has a bill the bills carry the honeycomb, so this shrinks to one slim line (the count and a small "Share a bill" capsule). Tokens: `Theme.Surface.fill2`, `Theme.Radius.hiyCard` (18 points when slim).

## BillCardView (bill card)

`Views/HiyveViews.swift`. A bill in a hiyve's thread (D-091): title and total, the honeycomb of who has paid, a progress bar and "{collected} of {total} settled". **Footer:** for someone who owes a share, `PrimaryButton` "Pay my {amount}" (the amount sheet with the share's amount locked and the bill's name as the note); for the one who paid, "Waiting on {n}"; for someone who paid, "Paid ✓"; settled: a honey rim, "Sweet. Everyone's in." and the line under it. **Screens:** `popover-hiyve-bill-five`, `popover-hiyve-bill-five-light`, `window-hiyve-bill-twelve-settled`.

## NewHiyveScreen and ShareBillScreen

`Views/HiyveViews.swift`. *Start a hiyve* (route `.newHiyve`, from the gear menu or the sidebar's "Start a hiyve" row): a name, an "Add someone by @tag" field, and the people this Mac has hiy'd who are on Hiy, each with a honey check; "{n} of 12 people, you included"; "Open the hiyve". *Share a bill* (route `.shareBill(hiyveID)`): what it was, what you paid, who shares it (everyone checked, including you), "{amount} each" computed by the same even division the relay uses (`Bill.divide`), "Share it". Both keep their errors on the screen in `Theme.Action.destructiveText`, and say nothing when Touch ID is cancelled. **Screens:** `popover-hiyve-new`, `popover-hiyve-share-bill`.

## SettingsMenuCard, BackChevron, WalletCardBackground

`Views/RootViews.swift`, `Views/Components.swift`, `Views/BalanceHeader.swift`. *SettingsMenuCard*: the gear's glass pane (rows: Hiy, Start a hiyve, Wallet, Settings; each a honey glyph in a glass tile, a honey rim on the hovered row; `.glassEffect` on macOS 26, `.ultraThinMaterial` before). *BackChevron*: the back arrow as an SF Symbol so it sits on the text's centre line; the whole control is the hit area. *WalletCardBackground*: the balance card's honey gradient, richer in light appearance. **Screens:** `settings-menu-card`, `settings-menu-card-light`.

## HiyveMemberPicker

The list shown when Hiy or Ask is started from inside a hiyve: that hiyve's other members (never me), titled "Who in {name}?". Choosing one opens the amount sheet in the right mode. A conversation that is not a hiyve still uses the global people search.

## Wallet card glide

The wallet card is one view. It sits in the sidebar, and when "Your Hiy" opens it glides (matched geometry, spring) to the top of the right pane and stays pinned while only the history scrolls; the sidebar shows no card meanwhile. Leaving the screen glides it back. Reduce Motion: no animation.

