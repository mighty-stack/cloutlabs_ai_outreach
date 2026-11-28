# Outreach (CloutLabs AI Outreach Agent)

```
every 10 min   planner   → pairs brands with creators: one batch = one brand + up to 3 creators → "draft"
every 3 min    drafter   → AI writes the email from the creators' real facts; code checks it, adds the
                           disclosure + unsubscribe footer → "needs_review" (the first N) or "approved"
every minute   sender    → approved batches, a few per run: kill switch, suppression, creators still active,
                           warm-up cap, provider limit → send → "sent"
email worker → /hooks/inbound-email → replies to pitch-<token>@reply domain → rules, then AI → label
                           → interested/question: a lead per featured creator + webhook to the CloutLabs app
SES / providers → bounces and complaints → suppression list + the ramp's throttle
/v1/u/<token>  → unsubscribe page (and the one-click header target)
```

| Folder / file | What it is |
|---|---|
| `core/` | Pure logic, no framework or database: ramp, provider allocation, lock rules, matching, prompts, draft checks, unsubscribe tokens, reply rules. Covered by `test/outreach-core.spec.ts`. |
| `*.service.ts` | The Nest services that use the database, queues, AI and mail. |
| `outreach.controller.ts` | What the CloutLabs app calls (site key), plus the public unsubscribe pages and the provider bounce hook. |
| `admin.controller.ts` | Staff: review queue, kill switch, unsorted replies, stats. |

Everything is off until `OUTREACH_ENABLED=true`, and the per-site kill switch (`ol_settings.kill_switch`) starts ON.
The full guide is `docs/CLOUTLABS_OUTREACH.md`.
