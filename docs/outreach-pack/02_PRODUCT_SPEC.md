# Product Spec: CloutLabs AI Outreach Agent

> Original product spec. The running behaviour is in `docs/CLOUTLABS_OUTREACH.md`; where they differ (for example the free week starting at first consent), that file is the source of truth.

## Goal
Win brand opportunities for creators automatically, so every creator gets exposure without doing outreach themselves, and make the interactive layer a paid upgrade.

## Actors
- **Creator**: registered on CloutLabs, has a profile and score.
- **Brand**: a small business, agency or organisation found by discovery or self-registered.
- **CloutLabs ops**: reviews early emails, handles escalations, flips the kill switch.

## Core flow
1. Creator signs up and ticks consent: "Let CloutLabs contact brands on my behalf using AI." Consent timestamp and wording version stored.
2. Daily job builds **batches**: one brand plus up to 3 matched creators (score >= 40, brand not contacted in the last 14 days, not suppressed, creators rotated fairly).
3. LLM writes a short pitch from the creators' public facts only. Code validates it (no invented numbers, links, hype). Rejected drafts are regenerated once, then held for human review.
4. Code appends the disclosure and unsubscribe footer, sets one-click unsubscribe headers, and queues the send.
5. Sender takes today's cap (warm-up ramp and health), spreads sends across providers, skips suppressed or bounced addresses.
6. Replies arrive in a CloutLabs inbox. An opt-out phrase check runs first, then the LLM classifies (interested, not_now, question, unsubscribe, out_of_office, other). Unsubscribes go to the suppression list immediately.
7. Interested replies create a **lead** for each featured creator. The creator is notified in-app.

## Creator states
| State | Meaning |
|---|---|
| `no_consent` | Agent does nothing for this creator. |
| `active` | Included in batches. |
| `paused` | Creator stopped it. Free, always possible. |
| `deleted` | Data removal requested. |

Interaction tier (separate from agent state): `free_window` (first 7 days), `pro` (paying), `locked` (after the window, unpaid).

## Lock rules
The free week starts when the creator first turns the agent on (first consent), not at signup, so nobody loses it before seeing the feature. Withdrawing and re-consenting does not restart it. Outreach runs in every tier while the agent is `active`.

| Action | Free window | Locked | Pro |
|---|---|---|---|
| View summary (brands contacted, replies, leads) | Yes | Yes | Yes |
| Tap "I'm available" on an interested brand | Yes | Yes | Yes |
| Pause or resume, withdraw consent, delete data | Yes | Yes | Yes |
| Edit basic profile | Yes | Yes | Yes |
| Edit pitch/voice, target niches/locations | Yes | No | Yes |
| Approve or reject drafts | Yes | No | Yes |
| Reply to brands, see brand contacts and threads | Yes | No | Yes |
| Priority boost / higher volume | Yes | No | Yes |

Enforced in the API with `canDo(creator, action)` (see `reference/src/lock.js`), never only in the UI.

## What a locked creator sees
- Counters: brands contacted, interested replies.
- Each interested brand as a card with category and city, brand name and contact blurred, and two buttons: **I'm available** (free) and **Unlock to connect** (paid).
- Always-visible **Pause agent** and **Delete my data**.

## Brand-side handling after the lock
- Interested brand, creator unpaid: CloutLabs replies on the creator's behalf: "Thanks, we'll connect you shortly", and in the same message offers up to 2 other available creators. Never leave a brand unanswered.
- Brand asks a question: route to a human or a templated answer. The LLM does not negotiate price or terms.

## User-facing copy (draft, needs legal review)
**Consent:** "I agree that CloutLabs may contact businesses on my behalf to find opportunities for me, using AI-assisted emails based on my CloutLabs profile. Emails will say they are sent by CloutLabs on my behalf. I can pause the agent or withdraw this consent at any time, free of charge."

**Lock banner:** "Your free week of full access has ended. CloutLabs keeps reaching out for you. Upgrade to edit your pitch, approve emails and reply to brands."

**Email footer (added by code):** "Sent by CloutLabs on behalf of [names], using an AI-assisted outreach tool. Not interested? Unsubscribe: [link]"

## Metrics
Delivery rate, bounce rate (< 2%), complaint rate (< 0.1%), reply rate, positive-reply rate, leads per creator, free-to-paid conversion after the lock, time to first lead, unsubscribe rate.

## Non-goals
Auto-DMs on social platforms, price or contract negotiation, creator payouts, guaranteeing results to creators.
