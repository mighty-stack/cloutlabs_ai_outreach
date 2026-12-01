# CloutLabs outreach API (v1)

Base: `https://engine.cloutlabs.name.ng/v1`. Errors are `application/problem+json` with a stable `code`.

## From the CloutLabs app (server to server, header `X-Site-Key: sk_cloutlabs_...`)

The creator's id is the id in your own database. Never call these from the browser.

| Call | What it does | Locked creators |
|---|---|---|
| `PUT /outreach/creators/{id}` | Create or update. Body fields (all optional except `name` on first call): `name, niche, secondary_niches[<=5], city, country, followers, engagement_rate, completed_gigs, min_rate, platforms[], portfolio_url, profile_url, clout_score, tone (friendly/professional/playful), consent {given, version}, agent_paused, plan (free/pro), plan_expires_at, free_window_ends_at` | n/a (server) |
| `GET /outreach/creators/{id}` | State: `agent_state` (active/paused/no_consent), `tier` (free_window/pro/locked), `locked`, dates | allowed |
| `GET /outreach/creators/{id}/summary` | `brands_contacted, replies, leads, new_leads, confirmed` plus state | allowed |
| `GET /outreach/creators/{id}/leads` | Leads. Locked creators get `masked: true` and only category/city/interest | masked |
| `GET /outreach/creators/{id}/leads/{leadId}` | Full lead: brand name, website, contact email, reply text | 403 `locked` |
| `POST /outreach/creators/{id}/leads/{leadId}/confirm` | "I'm available" | allowed |
| `POST /outreach/creators/{id}/agent/pause` and `/resume` | Pause or resume | allowed |
| `PUT /outreach/creators/{id}/consent` | `{given: true|false, version?}` | allowed |
| `PATCH /outreach/creators/{id}/preferences` | `tone` (needs edit_pitch), `secondary_niches` / `min_rate` (needs edit_targets) | 403 `locked` |
| `DELETE /outreach/creators/{id}` | Erase personal details, cancel unsent emails | allowed |
| `POST /outreach/brands/import` | `{brands:[{name, category, niches_wanted[], city, country, website, budget_max, source, contacts:[{email, source_url}], contact_forms:[{url, source_url}]}]}` up to 500; returns counts. Import only publicly listed business contacts and include their source URLs. Forms require separate staff permission review before a submission. | n/a |
| `GET /partner/webhooks` | List this site's registered endpoints | n/a |
| `POST /partner/webhooks` | Register `{url, events:["outreach.lead_created","outreach.batch_sent"]}`; accepts public HTTPS URLs, up to 5 endpoints, secret returned once | n/a |
| `DELETE /partner/webhooks/{endpointId}` | Remove an endpoint and pending deliveries | n/a |

Webhook events (signed `X-Ijobs-Signature: t=<unix>,v1=<hex>`; verify as in `integrations/klout-server/lib/webhook.js`):
- `outreach.lead_created`: `site_user` = creator id; `data: {lead_id, interest, brand_category}`.
- `outreach.batch_sent`: `data: {batch_id, brand_category, brand_city}`.

## Public and provider hooks
- `GET /u/{token}` shows an unsubscribe button; `POST /u/{token}` unsubscribes (also the one-click `List-Unsubscribe-Post` target).
- `POST /hooks/outreach/delivery`: `{provider, type: bounce|complaint, address, message_id?}` with header `x-outreach-signature: sha256=<hex HMAC-SHA256 of the raw body with OUTREACH_DELIVERY_SECRET>`.
- The Cloudflare email worker posts replies to `/hooks/inbound-email` with an `x-ijobs-signature` HMAC header and the parsed message fields. Addresses starting `pitch-` are routed through email outreach; `form-` replies are stored for staff review.
- Amazon SES/SNS posts bounce and complaint notifications to `/hooks/ses`; SNS signatures and configured topic ARNs are verified.

## Staff (signed-in staff on the CloutLabs site; `Authorization: Bearer <access token>`)
`GET /admin/outreach/queue?status=`, `POST /admin/outreach/batches/{id}/approve` `{subject?, body?}`, `POST /admin/outreach/batches/{id}/reject`, `GET /admin/outreach/replies?label=`, `GET /admin/outreach/creators`, `POST /admin/outreach/brands/import`, `GET|PUT /admin/outreach/settings` `{kill_switch?, manual_review_first_n?}`, and `GET /admin/outreach/stats`.

Discovery and forms: `GET|POST /admin/outreach/discovery` (starting discovery is admin-only; body `{query, limit?}`), `GET /admin/outreach/forms?status=...`, `POST /admin/outreach/forms/{id}/approve` `{permission_confirmed:true}`, `POST /admin/outreach/forms/{id}/submit` `{creator_external_ids, message}`, and `GET /admin/outreach/form-replies`. Form permission approval and submission require an admin. Other staff tools allow admins and moderators.
