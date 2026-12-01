# Architecture

## Components
```
Brand sources -> [Discovery/Import] -> brands, brand_contacts
Creators ------> [Consent + settings] -> creator_agent_settings
                         |
                 [Daily batch job]  -> matching.js (SQL/code scoring)
                         |
                 [Draft generator]  -> LLM wrapper -> validateDraft -> composeEmail
                         |
                 [Safety gate]      -> passing drafts auto-approve; failed checks are held
                         |
                 [Sender]           -> ramp.js cap -> providers.js allocation -> email providers
                         |
                 [Inbound replies]  -> opt-out check -> LLM classifier -> replies, leads
                         |
                 [Creator dashboard + lock middleware (canDo)]
```

## Daily job order
1. Read `send_settings` (start date, kill switch) and the last 7 days of stats, call `dailyCap`.
2. Subtract emails already sent today. Stop if nothing left.
3. Build batches (`buildBatches`) up to the remaining cap.
4. For each batch: draft, validate (one retry), compose, `preSendCheck`, then allocate to a provider and send.
5. Record the batch, provider, status and any error. Update `last_contacted_at` and creator `recent_placements`.

## Email capacity
- Target ceiling about 1,000/day across several providers, reached only through the warm-up ramp: 30, 100, 250, 250, 500, 500, 1000 per day by week since first send.
- Step down automatically if the rolling bounce rate exceeds 2% or the complaint rate exceeds 0.1%. Pause entirely above 0.3% complaints.
- Domain reputation follows the sending domain, not the provider, so splitting across providers does not skip warm-up. Use one dedicated sending subdomain with SPF, DKIM and DMARC.
- Check each provider's current limits and its rules on cold email. Use each account within its own terms.
- The real limit is brand supply: 1,000/day would need about 30,000 distinct brands a month. Expect a few hundred good emails a day.

## Free-tier stack (verify each before relying on it)
| Need | Option |
|---|---|
| Scheduling | Cron on current host, `pg_cron`, GitHub Actions or Cloudflare Cron Triggers |
| Email sending | Your existing providers, with per-provider caps in config |
| Inbound replies | Provider inbound webhook or a free email-routing service |
| LLM | A free-tier Gemini Flash model behind `llm.js`; switch to Claude when revenue arrives |
| Brand discovery | Apify within its free credit, self-registered brands, public directories (published emails only) |
| Payments | Paystack or Flutterwave (per-transaction fees) |

## LLM usage
- One call per brand email (about 100 to a few hundred a day) plus one small classification per reply.
- Only whitelisted public fields reach the model (`publicFacts`). No emails, phones, IDs.
- JSON-only output, validated in code. Opt-out detection runs in code before the model.

## Security
- Secrets only in environment variables or the host's secret store. Rotate anything ever committed.
- Unsubscribe links are HMAC-signed (`unsubscribe.js`).
- Lock checks in the API layer or row-level rules.
- Audit log for consent, pause, delete, send, approve and plan changes.

## Main risks
| Risk | Mitigation |
|---|---|
| Spam placement | Ramp, caps, brand-centric emails, cooldown, verified addresses |
| Brands ignored after lock | CloutLabs replies and offers alternatives |
| Creator trust | Upfront disclosure, free pause/delete, honest dashboard |
| Hallucinated claims | Facts whitelist, validator, hold drafts that fail safety checks |
| Provider suspension | Check cold-email rules, watch complaint rate, fallback provider |
| Data protection | Consent log, suppression list, minimal data, legal review |
