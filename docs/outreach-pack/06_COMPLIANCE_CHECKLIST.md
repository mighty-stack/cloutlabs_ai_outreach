# Compliance and Sending-Hygiene Checklist

This is a working checklist, not legal advice. Have a lawyer review the consent wording and outreach practice for Nigeria and every country you email.

## Creators (the people being represented)
- [ ] Clear, separate consent for outreach on their behalf. Not buried in terms.
- [ ] Consent timestamp and wording version stored.
- [ ] Told upfront about the free week and the lock afterwards.
- [ ] Free, one-click pause, withdraw consent, and delete data. Never paywalled.
- [ ] Emails never claim anything not in their profile.
- [ ] Privacy policy explains what is shared with brands and with the LLM provider.

## Brands (the people being emailed)
- [ ] Use only addresses published for business contact, and record where each came from.
- [ ] Every email says who sent it and on whose behalf, and that it is AI-assisted.
- [ ] Working one-click unsubscribe plus an unsubscribe link in the footer.
- [ ] Suppression list checked before every send; opt-outs honoured immediately.
- [ ] Physical or postal address in the footer.
- [ ] Opt-out replies detected in code, not only by the LLM.
- [ ] Per-brand cooldown (14 days or more); no repeated chasing.

## Sending hygiene
- [ ] Dedicated sending subdomain with SPF, DKIM and DMARC configured.
- [ ] Warm-up ramp followed; do not jump to 1,000/day.
- [ ] Bounce rate under 2%, complaint rate under 0.1%; automatic throttle and pause.
- [ ] Each provider's acceptable-use and cold-email rules read; each account used within its terms.
- [ ] Verified addresses only; stop sending to hard bounces.
- [ ] Kill switch tested.

## Data and security
- [ ] Only whitelisted public profile fields sent to the LLM.
- [ ] Secrets in environment variables; any secret ever committed has been rotated.
- [ ] Audit log for consent, sends, approvals, deletes, plan changes.
- [ ] Data deletion actually removes or anonymises creator data, including drafts and leads.
