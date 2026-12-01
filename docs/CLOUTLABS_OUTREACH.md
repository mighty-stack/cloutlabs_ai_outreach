# CloutLabs Outreach Engine: guide

A standalone service that contacts brands on creators' behalf. It runs beside the CloutLabs MERN app (Steeze + klout-server), not inside it. It reuses selected shared infrastructure from the original i-jobs codebase: staff sign-in, site keys, webhooks, queues (BullMQ), AI budgets, email delivery, inbound email, and bounce/complaint handling.

## What it does
1. **Plan** (every 10 min): pairs each eligible brand with up to 3 matching creators (niche 50, location 25, budget 15, CloutLabs score 10; creators with fewer recent placements get a boost). Only as many as today's cap can send.
2. **Draft** (every 3 min): the AI writes a short email from the creators' public facts only. Code then rejects any draft with an invented number, unknown link, hype phrase, or no creator named. Two failed drafts are held for a person. Code (not the AI) adds the disclosure ("Sent by CloutLabs on behalf of ...") and the unsubscribe link.
3. **Safety gate**: passing drafts are auto-approved by default (`manual_review_first_n=0`). A staff member can configure a review count when needed; drafts that fail validation are held for a person after two attempts.
4. **Send** (every minute, a few per run): re-checks the kill switch, suppression list, bounce flags and that every featured creator is still active; counts against the warm-up cap and the chosen provider's own daily limit; spreads across providers round-robin.
5. **Replies**: arrive at `pitch-<token>@<reply domain>`. Rules label them first (opt-outs are always caught by rules), then the AI if unclear. *Interested* and *question* create a lead per featured creator and send a webhook to the CloutLabs app. An interested brand gets a short "we'll connect you" reply so it is never left waiting.
6. **Bounces and complaints** (SES, or other providers via a signed post): the address is suppressed everywhere and the provider's stats feed the throttle.
7. **Brand discovery** (staff-triggered): Hunter Discover returns candidate companies; public generic, found addresses are looked up within a 50-credit monthly limit. Optional Apify scraping is separately budgeted and disabled at `$0` by default.
8. **Contact forms**: detected forms wait for an admin to confirm site permission. Only simple same-host HTTPS forms are eligible; each approved target can be submitted once after checking creator consent, cooldown, kill switch, and daily cap. Replies sent to `form-<token>@<reply domain>` appear in the staff console.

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
2. **Run the tests**: `npm --prefix apps/engine run typecheck`, `npm --prefix apps/engine run build`, and `npm run db:test`. Engine integration tests additionally need PostgreSQL with pgvector and Redis as described in `apps/engine/test/README.md`; Docker is not installed in the current development environment. Also run `cd integrations/klout-server && npm test`.
3. **Deploy** following `infra/README.md`, adding the settings from `infra/cloutlabs.env.example`. Suggested hostnames (one level below your zone so Cloudflare's free certificate applies): `engine.cloutlabs.name.ng` for the API tunnel.
4. **Review the migration before deploying it.** Migration `0011_remove_ijobs_product.sql` is destructive: it removes legacy i-jobs data and schema. Back up the database, verify that the backup can be restored, and test the migration on a restored copy before applying it anywhere with data. After it is approved, migrate and seed; then issue the site key with `node dist/scripts/site-key.js cloutlabs` (shown once; put it in klout-server as `OUTREACH_SITE_KEY`).
5. **Sending domain**: verify `mail.cloutlabs.name.ng` in SES (DKIM, SPF, and a DMARC record), request production access (out of the SES sandbox), create the configuration set `cloutlabs-outreach` publishing Bounce and Complaint events to your SNS topic, and subscribe it to `https://engine.cloutlabs.name.ng/v1/hooks/ses`.
6. **Replies**: enable Cloudflare Email Routing for `reply.cloutlabs.name.ng` and send its catch-all to the existing email worker (`infra/email-worker`), which posts to `/v1/hooks/inbound-email`. Replies to `pitch-...` addresses are recognised automatically.
7. **Staff**: with `OUTREACH_SITE_SLUG=cloutlabs`, staff sign in with an email code on the CloutLabs site (`POST /v1/auth/...`, see `api/README.md`). After your first sign-in, make yourself an admin (as the database owner):
   ```sql
   INSERT INTO staff_members (user_id, role) SELECT id, 'admin' FROM users WHERE email = 'you@example.com';
   ```
8. **Connect the CloutLabs app**: see `integrations/klout-server/README.md` (client, Express routes, webhook, Paystack sync, backfill, React panel).
9. **Import brands** (`POST /v1/outreach/brands/import`, up to 500 per call): each address is checked for syntax and a mail server (MX) and flagged `email_verified`; only verified addresses are ever planned. Use only addresses the business published for contact, and record the source in `source_url`.
10. **Go live carefully**: finish `docs/outreach-pack/06_COMPLIANCE_CHECKLIST.md`; set `OUTREACH_ENABLED=true`; keep the kill switch ON; create a few test creators (with consent) and a few brands you control; flip the kill switch OFF (`PUT /v1/admin/outreach/settings`); read and approve the first emails in `GET /v1/admin/outreach/queue`; watch `GET /v1/admin/outreach/stats`.

## Staff console
Open `https://engine.cloutlabs.name.ng/v1/console/` (locally `http://localhost:3000/v1/console/`) and sign in with your staff email. Pages: Dashboard, Review queue, Replies, Creators, Brands, Discovery, Contact forms, and Settings. Discovery runs only when staff start them; every form target needs an admin's permission confirmation before a one-time submission. Form replies are shown alongside the form review page. Everything the console shows is plain text, and it is protected by staff sign-in on every call it makes.

## Staff API (`/v1/admin/outreach/...`, staff sign-in)
`GET queue?status=needs_review|held|failed|bounced`, `POST batches/:id/approve` (optionally with edited `subject`/`body`), `POST batches/:id/reject`, `GET replies?label=other`, `GET settings`, `PUT settings` (admin only), and `GET stats`. Discovery and forms: `GET|POST discovery` (start is admin-only), `GET forms?status=...`, `POST forms/:id/approve` and `POST forms/:id/submit` (admin-only), and `GET form-replies`. The console uses these endpoints; see `docs/CLOUTLABS_API.md` for request shapes.

## What is verified and what is not
Verified in the current workspace:
- Engine source and tests pass `npm run typecheck`; the engine passes `npm run build`.
- The isolated PGlite schema suite applies migrations and seeds and passes all 9 schema checks.
- Engine integration tests could not start because PostgreSQL was unavailable at `127.0.0.1:54329`; Docker is not installed here.

No deployed database was accessed or migrated. The migration test runs against an isolated in-memory database; it is not a substitute for testing `0011_remove_ijobs_product.sql` against a restored copy of the target database. Provider APIs and live email delivery were not used.

## Known gaps and decisions for you
- The console has no creator-facing screens: creators use the CloutLabs app (Steeze), which calls klout-server.
- Discovery requires `OUTREACH_DISCOVERY_ENABLED=true` and a Hunter key. Hunter's Discover search is free; the code allows at most 50 monthly credits for found generic domain lookups. Apify additionally requires an API token and an explicitly configured event budget; the safe default is `APIFY_MONTHLY_EVENT_BUDGET_USD=0`, and the application caps the value at US$5/month. Its usage ledger reserves the actor's current maximum rate of US$0.005 per email result, so lower account discounts cannot cause the configured cap to be exceeded. Event charges are separate from included platform usage credit.
- Contact-form submissions require `OUTREACH_CONTACT_FORMS_ENABLED=true` and admin confirmation for each form. The daily limit defaults to 5. Confirm the form and website terms permit outreach before approving; the code does not bypass login, CAPTCHA, site restrictions, or ambiguous forms.
- Provider bounces from Resend and Brevo are not read by the engine directly. Forward them (a small worker or your automation) to `POST /v1/hooks/outreach/delivery` signed with `OUTREACH_DELIVERY_SECRET` (`x-outreach-signature: sha256=<hex HMAC of the raw body>`).
- AI model names and free limits come from the i-jobs seed (`db/seeds/0001_reference_data.sql`) and can change; the pitch task reuses the `app_paragraph` budget and reply sorting reuses `reply_sort`. Check Groq's current limits.
- Consent wording, the email footer and cold-email practice need legal review for Nigeria and every market you email.
