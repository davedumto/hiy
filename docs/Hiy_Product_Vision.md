# Hiy: Product Vision and User Journey

Terminology follows /docs/GLOSSARY.md. Older terms in this document: channel, split, table = hiyve; drop = hiy, or claim when held for a non-user.

Status: Draft v1, 18 December 2026. Platform direction updated 19 December 2026 (see /docs/PLATFORMS.md).
Companion document: Hiy Technical Specification

---

## 1. What we are building

Hiy makes money feel like something you do together. You keep your people in your Mac's menu bar, or in the Hiy web app on your phone. You drop money on a person's face, attach a voice note, and watch it land. When friends split a bill, everyone sees it live, taps to pay, and sees the checkmarks fill in.

Payments are the mechanic. Fun, closeness, and participation are the product.

Updated 19 Dec 2026: see D-065 and PLATFORMS.md.

### The one-line pitch

Hiy is the fun way to pay the people you're with: drop money on a face, split the bill at the table, and send it with your own voice.

### What it is not

- It is not a cheaper remittance product. We do not compete on fee comparison tables.
- It is not a crypto wallet. Users never see seed phrases, gas, or addresses.
- It is not a bank. Hiy never holds user money or keys.

---

## 2. Why this works

Most payment apps treat money as a transaction: a form, a confirmation, a receipt. Group payments are awkward. Someone always ends up chasing everyone else, and the memo field goes unused.

Hiy treats the payment as part of the conversation:

- **Drop, don't fill in forms.** Money moves by dragging it onto a person.
- **Voice, not just text.** A voice note makes "here's $50 for dinner" feel personal.
- **Live group state.** A split is a shared moment. Everyone sees who has paid and who hasn't.
- **Presence at the table.** Bringing phones close starts a split. This is the "we are together" feeling.

---

## 3. Who it's for

### Primary: groups who already pay together

- Friends splitting meals, trips, and gifts
- Families handling shared household costs and gifts
- Small groups of creators or collaborators splitting project costs

These users already have group chats and already pay each other. Hiy gives them a better way to do the thing they do every week.

### Secondary: cross-border senders and receivers

- Diaspora members sending money home, with a voice note attached
- Families in Lagos, Mexico City, and São Paulo who want to send and receive together

This group is real and valuable, but it depends on both sides being on Hiy. We treat it as the second wave, after the group loop works.

### Early audience reality

The iPhone is a status device in many of our target cities, and Android users are a large share of the market. Hiy reaches both through the web app, installed from the browser as a PWA: Safari on iPhone, Chrome on Android. There is no native iPhone or Android app; the native app is for the Mac. We will validate with real groups which surface they actually use.

Updated 19 Dec 2026: see D-072 and PLATFORMS.md.

---

## 4. The core loop

1. A group forms in the menu bar (or a shared group face is created).
2. Someone starts a split ("Dinner, ₦120,000 for 4") or drops money on a friend.
3. Friends tap to join the split. Each person sees their share.
4. Each person pays with Touch ID on a Mac, or with the passkey prompt (Face ID or fingerprint) on the web. Checkmarks fill in live.
5. The group celebrates the settled bill, and voice notes and reactions stay in the group history.

The loop succeeds when a group settles something together and wants to do it again next week.

Updated 19 Dec 2026: see D-066 and PLATFORMS.md.

---

## 5. User journey (the story)

This follows the seven acts from the original concept, updated for the revised architecture.

### Act 1: First launch (0 to 30 seconds), no sign-up

Maya opens Hiy for Mac. There's no sign-up: no email, no password, no seed phrase.
The first screen says "No sign-up. Just your Touch ID."

- One tap and one Touch ID (her Mac's password if she prefers). Hiy makes a key
  inside her Mac's Secure Enclave. The key stays on this Mac and is not synced.
- Her wallet address exists right away and can receive money. Nothing is deployed
  or paid for until her first send.
- Hiy asks one optional question: "What should friends call you?" (On a Mac it
  suggests her account name.)

On a phone the story is the same through the web app: Tunde opens Hiy in Safari,
adds it to his Home Screen, and creates his wallet with a passkey (Face ID). The
passkey syncs through iCloud Keychain; on Android it syncs through Google Password
Manager. The web app is planned and not built yet.

Her home screen shows a $0.00 balance and her first faces. She can receive money
right away.

Updated 19 Dec 2026: see D-065, D-066 and PLATFORMS.md.

### Act 2: Getting money in (1 to 3 minutes)

Maya taps + Add Money.

- In Nigeria she enters an amount in naira or dollars and sees the exact dollar figure upfront. The first time, she completes a quick ID check. She transfers naira from her bank and sees dollars appear within minutes.
- Her balance updates live.

She can also just wait to receive a drop. No loading is needed to receive. (For the hackathon the ramp is mocked and marked test mode; the testnet faucet adds test money.)

Updated 19 Dec 2026: see D-069 and PLATFORMS.md.

### Act 3: Adding people (three ways)

**In the same room.** Maya taps Nearby, and her friend Tunde's face appears. She drags ₦40,000 onto it, confirms with Touch ID, and it's done. (Nearby is planned for two Macs only. On the web, and between a Mac and the web, a tag or an invite link does the same job.)

**Group dinner split.** Maya opens a ₦120,000 split for four people. She shares the hiyve link or code at the table. Everyone sees "Join Dinner Split, ₦30,000," taps once, and the four faces connect. People can join from a Mac or from the web.

**Already on Hiy.** Ada sends an invite link in any messaging app. It is one https link. The page offers "Open in Hiy for Mac" or "Continue on the web", and Hiy opens to "Add Ada to your faces?" Maya taps Add. (Invite links are planned, not built.)

**Not on Hiy yet.** Maya drops $50 with a voice note to her cousin Sofia, who isn't on Hiy. Hiy holds the $50 in a claim that Sofia can pick up. A message with an invite link invites Sofia to claim it. She opens the link, continues on the web (or opens Hiy for Mac), and confirms with her passkey or Touch ID. The $50 lands in her wallet.

Updated 19 Dec 2026: see D-070 and PLATFORMS.md.

### Act 4: The everyday drop (about 5 seconds)

Maya drags $100 onto Ada's face, holds to record "for the rent, thank you," and confirms with Touch ID. Ada's device chimes about five seconds later with the amount and the voice note.

Maya can also say "send Sofia $100 for the website designs." Hiy prepares the payment, and Maya confirms with Touch ID. The AI never sends money on its own.

### Act 5: Receiving

Ada gets the notification with Maya's face, the amount, the voice note, and a live transcript. She chooses to:

- Hold it as digital dollars
- Pass it to another friend in five seconds
- Cash it out to her naira bank account

### Act 6: Cashing out

Ada drags $100 onto her 🏦 Bank face.

- The first time, she links her Nigerian bank account with her name verified through the partner.
- She sees the locked payout before confirming, for example "$100 → ₦152,000."
- She confirms with Touch ID or her passkey. Her bank receives the funds within minutes, and the hiyve shows ✓ Delivered. (Cash-out is mocked and marked test mode for the hackathon.)

For cash pickup, she can drag the amount onto 💵 Cash and collect with a reference code.

### Act 7: Day 30, a new device

What happens depends on the platform, and the difference is deliberate.

- **On the web,** Maya signs in to her Google or Apple account on a new phone and
  opens Hiy. The browser offers her existing passkey. One Face ID or fingerprint,
  and her wallet and balance are back. (Planned, not built.)
- **On a Mac,** the key lives in that Mac's Secure Enclave and is not synced. A new
  Mac starts with a new wallet; the old one stays with the old Mac. Hiy does not
  restore a Mac wallet, and for the hackathon, guidance is one device per person.
- A person who uses both a Mac and a phone has two separate wallets. Planned for
  later: a phone passkey added as a second signer on the same smart account.

Updated 19 Dec 2026: see D-066, D-068 and PLATFORMS.md.

---

## 6. Revenue model

Payments between users are free. Revenue comes from the layers around them, in this order:

1. **Premium group features (subscription).** Unlimited splits, custom split rules, group history export, recurring pot accounts for trips, savings, or household budgets.
2. **Cash-in and cash-out margin.** A disclosed rate, shown in full before confirmation. This is where partner costs from Linq and Koywe are covered.
3. **Cosmetic and expressive purchases.** Animated reactions, face themes, celebration effects for settled splits. Purely cosmetic.
4. **Business and freelancer tools.** Invoicing, recurring client billing, and team expense splits, as a separate workspace tier.
5. **Creator and event packs.** Themed bundles for birthdays, weddings, church and community groups, and trips.
6. **Partner referrals and sponsored experiences.** Later, once engagement is strong. Clearly labelled and capped.

Avoid mechanics that feel like gambling or pressure, such as randomized rewards, countdowns to spend, or leaderboards on who paid least.

Open question: the margin on cash-out must cover partner spreads and sponsored network fees at launch volumes. We need written rate cards from Linq and Koywe before we model this.

---

## 7. Hackathon scope (Stellar Hacks: Full Orbit)

Submissions close 29 December 2026 at 21:00 (UTC+1). Judging rewards working product (30), innovation (25), market fit (25), and code quality (20). Only work done during the hackathon is scored. Everything runs on Stellar testnet.

### What we will build in the window

Status as of 19 December 2026.

- **Built:** Hiy for Mac, with a wallet whose key is a Secure Enclave key behind Touch ID; sending testnet USDC (a hiy) to a person on Hiy as one direct transfer; a held claim for a phone number not on Hiy (accept, decline, refund after 24 hours); tags and the test-money faucet.
- **Planned, not built:** a voice note with a hiy; asks; a group split (hiyve) with live checkmarks; the Hiy web app with a passkey wallet; the relay hosted over https; one https invite link.
- Clear README, testnet contract IDs, transaction hashes, and one run command.

### What we will show as stubbed

- Linq and Koywe ramps (adapter interfaces with mock responses, labelled test mode on both platforms)
- Claimable drops to people not yet on Hiy: one working path, built (see above)
- Apple-native sync (CloudKit and iCloud): not used on any platform (D-065)

### What we will not build in the window

- A native iOS or iPadOS app (never planned; D-065)
- A notarized Mac build and the paid Apple Developer Program
- Streaming rules, receipt parsing, Pay-to-Unlock files
- Real ramps, mainnet
- Restoring a Mac wallet on a new Mac

Honesty in the README counts for code quality. Judges are told clearly what is finished and what is mocked.

Updated 19 Dec 2026: see D-065, D-069, D-071 and PLATFORMS.md.

---

## 8. Success measures

For the hackathon demo:
- A judge can clone the repo and run the split flow in under 10 minutes.
- A group of at least five real testers completes a split, and we record what happened.

For the first real release:
- Groups settle at least one split per week.
- The median split completes within one day.
- Users reply to or react to a voice note in a majority of groups.
- Cash-out margin is positive at launch volumes.

---

## 9. Decisions still open

Updated 19 Dec 2026: see D-065 to D-072 and PLATFORMS.md.

1. **Android.** Closed by D-072: served through the web app.
2. **Claim flow for non-users.** Which deferred-link approach do we use for people who open an invite after receiving a claim? One https link (D-070); the claim itself is built (D-039, D-060).
3. **Partner chain.** Linq now appears to support more than one chain. Which chain and USDC route do we use for Hiy? Koywe Stellar support is still a blocker for real LatAm ramps.
4. **Recovery.** A Mac wallet is not recoverable (D-066). For the web, the passkey provider restores it. Open: adding a phone passkey as a second signer so one person can have one wallet on both (D-068).
5. **Business model timing.** Which revenue layer is first after the hackathon?
6. **Permanent passkey domain.** Chosen before real users, because passkeys are bound to the domain forever (D-066).
7. **Where the relay is hosted** over https, and under which domain (D-071).
