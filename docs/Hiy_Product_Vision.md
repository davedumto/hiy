# Hiy: Product Vision and User Journey

Terminology follows /docs/GLOSSARY.md. Older terms in this document: channel, split, table = hiyve; drop = hiy, or claim when held for a non-user.

Status: Draft v1, 18 December 2026
Companion document: Hiy Technical Specification

---

## 1. What we are building

Hiy makes money feel like something you do together. You keep your people in your Mac's menu bar and on your iPhone. You drop money on a person's face, attach a voice note, and watch it land. When friends split a bill, everyone sees it live, taps to pay, and sees the checkmarks fill in.

Payments are the mechanic. Fun, closeness, and participation are the product.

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

The iPhone is a status device in many of our target cities, and the Apple-first experience fits that. Android users are a large share of the market and are not served in the first release. We will validate with real groups whether the iPhone-first audience is large enough, and revisit Android once we know.

---

## 4. The core loop

1. A group forms in the menu bar (or a shared group face is created).
2. Someone starts a split ("Dinner, ₦120,000 for 4") or drops money on a friend.
3. Friends tap to join the split. Each person sees their share.
4. Each person pays with Face ID. Checkmarks fill in live.
5. The group celebrates the settled bill, and voice notes and reactions stay in the group history.

The loop succeeds when a group settles something together and wants to do it again next week.

---

## 5. User journey (the story)

This follows the seven acts from the original concept, updated for the revised architecture.

### Act 1: First launch (0 to 30 seconds), no sign-up

Maya downloads Hiy on her iPhone. There's no sign-up: no email, no password,
no seed phrase. Her Apple ID is the account.

- Hiy checks whether she already has a Hiy wallet on this Apple ID. She doesn't.
- One sheet appears: "Create your Hiy wallet. One Face ID. No passwords, no seed phrase."
- She confirms with Face ID. Her passkey is created and syncs through iCloud Keychain.
- Her wallet address exists right away and can receive money. Nothing is deployed
  or paid for until her first send.
- Hiy asks one optional question: "What should friends call you?"

Her home screen shows a $0.00 balance and her first faces. She can receive money
right away.

### Act 2: Getting money in (1 to 3 minutes)

Maya taps + Add Money.

- In Nigeria she enters an amount in naira or dollars and sees the exact dollar figure upfront. The first time, she completes a quick ID check. She transfers naira from her bank and sees dollars appear within minutes.
- Her balance syncs instantly to her Mac through iCloud.

She can also just wait to receive a drop. No loading is needed to receive.

### Act 3: Adding people (three ways)

**In the same room.** Maya taps Nearby, and her friend Tunde's face appears. She drags ₦40,000 onto it, confirms with Face ID, and it's done.

**Group dinner split.** Maya opens a ₦120,000 split for four people. She brings phones together at the table. Everyone sees "Join Dinner Split, ₦30,000," taps once, and the four faces connect.

**Already on Hiy.** Ada taps an invite link sent over iMessage. Hiy opens to "Add Ada to your menu bar?" Maya taps Add.

**Not on Hiy yet.** Maya drops $50 with a voice note to her cousin Sofia, who isn't on Hiy. Hiy holds the $50 in a claim that Sofia can pick up. An iMessage invites Sofia to claim it. When Sofia installs Hiy and confirms with Face ID, the $50 lands in her wallet.

### Act 4: The everyday drop (about 5 seconds)

Maya drags $100 onto Ada's face, holds to record "for the rent, thank you," and confirms with Face ID. Ada's phone chimes about five seconds later with the amount and the voice note.

Maya can also say "send Sofia $100 for the website designs." Hiy prepares the payment, and Maya confirms with Face ID. The AI never sends money on its own.

### Act 5: Receiving

Ada gets the notification with Maya's face, the amount, the voice note, and a live transcript. She chooses to:

- Hold it as digital dollars
- Pass it to another friend in five seconds
- Cash it out to her naira bank account

### Act 6: Cashing out

Ada drags $100 onto her 🏦 Bank face.

- The first time, she links her Nigerian bank account with her name verified through the partner.
- She sees the locked payout before confirming, for example "$100 → ₦152,000."
- She confirms with Face ID. Her bank receives the funds within minutes, and the channel shows ✓ Delivered.

For cash pickup, she can drag the amount onto 💵 Cash and collect with a reference code.

### Act 7: Day 30, a new phone

Maya signs in to her Apple ID on a new iPhone and opens Hiy. Hiy finds her existing
passkey and wallet through iCloud Keychain. One Face ID, and her wallet and balance
are back. Hiy never creates a second wallet for the same Apple ID.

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

Submissions close 29 December 2026 at 21:00 (UTC+1). Judging rewards working product (30), innovation (25), market fit (25), and code quality (20). Only work done during the hackathon is scored.

### What we will build in the window

- Passkey smart-account wallet on Stellar testnet (Face ID signs, no seed phrases)
- A drop: send testnet USDC from one account to another, with a voice note
- A group split: create a split, invite members, and see live checkmarks as each person pays
- Clear README, testnet contract IDs, transaction hashes, and one run command

### What we will show as stubbed

- Linq and Koywe ramps (shown as adapter interfaces with mock responses, labelled clearly)
- Claimable drops to people not yet on Hiy (designed, with one working path)
- Apple-native CloudKit sync (replaced with a local store for the demo, if needed)

### What we will not build in the window

- Mac menu bar app
- Streaming rules, receipt parsing, Pay-to-Unlock files
- Android

Honesty in the README counts for code quality. Judges are told clearly what is finished and what is mocked.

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

1. **Android.** Launch Apple-only, or fund an Android group experience in the second release?
2. **Claim flow for non-users.** Which deferred-link approach do we use for people who install after receiving a claim? (See the technical spec, section 4.5.)
3. **Partner chain.** Linq now appears to support more than one chain. Which chain and USDC route do we use for Hiy?
4. **Recovery.** What is the default recovery path if a user loses their Apple account? (See the technical spec, section 3.4.)
5. **Business model timing.** Which revenue layer is first after the hackathon?
