# CloutLabs Outreach Engine: guide

A standalone service that contacts brands on creators' behalf. It runs beside the CloutLabs MERN app (Steeze + klout-server), not inside it. It is built on the i-jobs engine, reusing its sign-in for staff, partner site keys, webhooks, queues (BullMQ), AI budget (Groq free tier), email sending (SES), the Cloudflare inbound-email worker, and its bounce/complaint handling.

## What it does
1. **Plan** (every 10 min): pairs each eligible brand with up to 3 matching creators (niche 50, location 25, budget 15, CloutLabs score 10; creators with fewer recent placements get a boost). Only as many as today's cap can send.
2. **Draft** (every 3 min): the AI writes a short email from the creators' public facts only. Code then rejects any draft with an invented number, unknown link, hype phrase, or no creator named. Two failed drafts are held for a person. Code (not the AI) adds the disclosure ("Sent by CloutLabs on behalf of ...") and the unsubscribe link.
3. **Review**: the first `manual_review_first_n` (default 50) emails wait in a staff queue. After that they are approved automatically.
4. **Send** (every minute, a few per run): re-checks the kill switch, suppression list, bounce flags and that every featured creator is still active; counts against the warm-up cap and the chosen provider's own daily limit; spreads across providers round-robin.
5. **Replies**: arrive at `pitch-<token>@<reply domain>`. Rules label them first (opt-outs are always caught by rules), then the AI if unclear. *Interested* and *question* create a lead per featured creator and send a webhook to the CloutLabs app. An interested brand gets a short "we'll connect you" reply so it is never left waiting.
6. **Bounces and complaints** (SES, or other providers via a signed post): the address is suppressed everywhere and the provider's stats feed the throttle.

## Creator rules (enforced here, in `core/lock.ts` and `creators.service.ts`)
- **Consent first.** No consent means the agent does nothing for that creator.
- **Free week** of full access starts at first consent (default 7 days, `OUTREACH_FREE_WINDOW_DAYS`). Withdrawing and re-consenting does not restart it.
- **After the free week** (not Pro): outreach continues. The creator can still view their summary, tap "I'm available", pause, withdraw consent, delete their data, edit basic profile. They cannot edit pitch tone or targets, or see brand names and contact details (they see "a restaurant in Lagos is interested").
- **Pro**: everything. The CloutLabs app tells the engine (`plan: "pro"`, `plan_expires_at`) after Paystack confirms payment.
- Stopping the agent, withdrawing consent and deleting data are free forever. Deleting erases the creator's personal details and cancels unsent emails; emails already sent cannot be recalled.

Not built yet: replying to brands from inside the app (`reply_to_brand`, `approve_drafts` are defined in the lock rules but no endpoint uses them). Pro creators currently see the brand's name, website and contact email, and reply themselves.

## Email capacity and safety
- Warm-up: 30, 100, 250, 250, 500, 500, 1000 sends a day by week since the first send. Step down automatically when the 7-day bounce rate is over 2% or complaints over 0.1%; pause above 0.3% complaints.
- `OUTREACH_PROVIDERS="ses:300,resend:100,brevo:300"`: the providers in use and each one's own daily limit. SES, Resend and Brevo are supported; a provider without its key is skipped. Check each provider's current limits and its rules on cold email, and use every account within its terms.
- Domain reputation belongs to the sending domain, not the provider, so warm-up applies however many providers you use.
- The kill switch (`PUT /v1/admin/outreach/settings {"kill_switch": true}`) stops everything within a minute. It starts ON.

## Setup
1. **Clone and keep it private.** Confirm the group may reuse the i-jobs code. Use fresh keys and CloutLabs' own accounts (SES, Cloudflare, Groq, R2); never the other products'.
2. **Run the tests** (Codespace or any machine with Docker): `npm install && npm test`, then `npm run db:test`. Both Postgres-backed suites need the environment described in `apps/engine/test/README.md`. Also run `cd integrations/klout-server && npm test`.
3. **Deploy** following `infra/README.md`, adding the settings from `infra/cloutlabs.env.example`. Suggested hostnames (one level below your zone so Cloudflare's free certificate applies): `engine.cloutlabs.name.ng` for the API tunnel.
4. **Migrate and seed**: the `migrate` service applies `0009_outreach.sql` and the CloutLabs seed. Then issue the site key: `node dist/scripts/site-key.js cloutlabs` (shown once; put it in klout-server as `OUTREACH_SITE_KEY`).
5. **Sending domain**: verify `mail.cloutlabs.name.ng` in SES (DKIM, SPF, and a DMARC record), request production access (out of the SES sandbox), create the configuration set `cloutlabs-outreach` publishing Bounce and Complaint events to your SNS topic, and subscribe it to `https://engine.cloutlabs.name.ng/v1/hooks/ses`.
6. **Replies**: enable Cloudflare Email Routing for `reply.cloutlabs.name.ng` and send its catch-all to the existing email worker (`infra/email-worker`), which posts to `/v1/hooks/inbound-email`. Replies to `pitch-...` addresses are recognised automatically.
7. **Staff**: with `IJOBS_SITE_SLUG=cloutlabs`, staff sign in with an email code on the CloutLabs site (`POST /v1/auth/...`, see `api/README.md`). After your first sign-in, make yourself an admin (as the database owner):
   ```sql
   INSERT INTO staff_members (user_id, role) SELECT id, 'admin' FROM users WHERE email = 'you@example.com';
   ```
8. **Connect the CloutLabs app**: see `integrations/klout-server/README.md` (client, Express routes, webhook, Paystack sync, backfill, React panel).
9. **Import brands** (`POST /v1/outreach/brands/import`, up to 500 per call): each address is checked for syntax and a mail server (MX) and flagged `email_verified`; only verified addresses are ever planned. Use only addresses the business published for contact, and record the source in `source_url`.
10. **Go live carefully**: finish `docs/outreach-pack/06_COMPLIANCE_CHECKLIST.md`; set `OUTREACH_ENABLED=true`; keep the kill switch ON; create a few test creators (with consent) and a few brands you control; flip the kill switch OFF (`PUT /v1/admin/outreach/settings`); read and approve the first emails in `GET /v1/admin/outreach/queue`; watch `GET /v1/admin/outreach/stats`.

## Staff console
Open `https://engine.cloutlabs.name.ng/v1/console/` (locally `http://localhost:3000/v1/console/`) and sign in with your staff email. Pages: Dashboard (today's sends against the warm-up cap, providers, kill switch state), Review queue (read, edit, approve or reject the first emails), Replies (including the ones the AI could not label), Creators, Brands (paste a CSV to import), Settings (kill switch, how many emails to review by hand). Everything the console shows is plain text, and it is protected by the staff sign-in on every call it makes.

## Staff API (`/v1/admin/outreach/...`, staff sign-in)
`GET queue?status=needs_review|held|failed|bounced`, `POST batches/:id/approve` (optionally with edited `subject`/`body`), `POST batches/:id/reject`, `GET replies?label=other`, `GET settings`, `PUT settings` (admin only), `GET stats`. The console uses these endpoints; you can also call them directly (`docs/CLOUTLABS_API.md`). Extra: `GET creators` and `POST brands/import`.

## What is verified and what is not
Verified here (offline, no Postgres/Redis/Nest packages available):
- The core logic: 18 unit tests pass, and it type-checks under TypeScript strict mode (`apps/engine/test/outreach-core.spec.ts`).
- The MERN integration kit: 13 tests pass (`integrations/klout-server`).
- A local type check of the whole outreach module with external packages stubbed found and fixed one real error; it cannot check Kysely, NestJS or zod usage.

**Not run:** the migration, the database-backed services and controllers, the queue wiring, the provider adapters against real APIs, and the changes to existing files (`config.ts`, `scheduler.ts`, `hooks.controller.ts`, `inbound.service.ts`, `webhooks.service.ts`, module files). Treat the first `npm run build`, `npm test` and `npm run db:test` as the real test; expect a few type or SQL fixes. The i-jobs test suite and `db/tests/schema.test.mjs` (updated to expect 4 sites and extended with outreach checks) are the safety net for the existing behaviour.

## Known gaps and decisions for you
- `api/openapi.yaml` was not updated for the outreach endpoints (see `docs/CLOUTLABS_API.md`). The console has no creator-facing screens: creators use the CloutLabs app (Steeze), which calls klout-server.
- The i-jobs website (`apps/web`) was removed. After pulling this version, run `npm install` once and commit `package-lock.json` if it changes (the lock file was pruned by hand, so npm may tidy it).
- Brand discovery is import-based. Scraping sources (for example Apify) must respect each site's terms and local law; imported addresses should be ones businesses published for contact.
- Provider bounces from Resend and Brevo are not read by the engine directly. Forward them (a small worker or your automation) to `POST /v1/hooks/outreach/delivery` signed with `OUTREACH_DELIVERY_SECRET` (`x-outreach-signature: sha256=<hex HMAC of the raw body>`).
- AI model names and free limits come from the i-jobs seed (`db/seeds/0001_reference_data.sql`) and can change; the pitch task reuses the `app_paragraph` budget and reply sorting reuses `reply_sort`. Check Groq's current limits.
- Consent wording, the email footer and cold-email practice need legal review for Nigeria and every market you email.
