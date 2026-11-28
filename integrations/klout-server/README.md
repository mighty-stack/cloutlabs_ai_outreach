# Connecting klout-server (MERN) to the Outreach Engine

Plain JavaScript (CommonJS), Node 18+, no dependencies except Express (and Mongoose for the optional examples).

```
Steeze (React) ──/api/agent/*──▶ klout-server ──X-Site-Key──▶ Outreach Engine
                                       ▲                            │
                                       └──── signed webhooks ───────┘   (lead created, email sent)
Paystack ──▶ klout-server ──plan: pro──▶ Outreach Engine
```

The engine decides what a creator may do (the lock rules); klout-server never trusts the browser for that.

## Steps
1. Copy this folder into klout-server (for example `integrations/outreach/`) and add the env vars from `examples/server-wiring.js`.
2. Issue the site key on the engine (`node dist/scripts/site-key.js cloutlabs`) and set `OUTREACH_ENGINE_URL`, `OUTREACH_SITE_KEY`.
3. Mount the router and webhook as in `examples/server-wiring.js` (the webhook needs the raw body, before `express.json()`).
4. Register the webhook once (the secret is shown once; keep it as `OUTREACH_WEBHOOK_SECRET`):
   ```js
   await client.registerWebhook('https://<your-klout-server>/webhooks/outreach');
   ```
5. Call `client.upsertCreator(id, mapCreator(creator))` whenever a creator edits their profile. Edit the field lists in `lib/mapCreator.js` to match your schema.
6. After Paystack confirms payment call `onPaymentSucceeded`; when a subscription ends call `onSubscriptionEnded` (`examples/paystack-plan-sync.js`).
7. Backfill existing creators with `scripts/backfill-creators.js --dry-run`, then for real. It never sets consent.
8. Add `examples/AgentPanel.jsx` to Steeze and show the consent text and the free-week/lock messages from `docs/outreach-pack/02_PRODUCT_SPEC.md` (have it legally reviewed).

## Tests
`npm test` runs 13 dependency-free tests (client requests, signature checking and replay protection, route error shaping, field mapping).
