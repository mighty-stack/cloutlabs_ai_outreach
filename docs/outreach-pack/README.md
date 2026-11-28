# Outreach pack (background documents)

Written before the engine was adapted. Kept for the product reasoning:

- `02_PRODUCT_SPEC.md`: what the agent does, creator states, the lock rules, copy.
- `03_ARCHITECTURE.md`: the daily job order, the email warm-up ramp and capacity, risks.
- `06_COMPLIANCE_CHECKLIST.md`: consent, opt-out, data and sending-hygiene checks. Work through it before turning the agent on.

The build plan, SQL schema and reference code from that pack are replaced by the real implementation in this repository
(`db/migrations/0009_outreach.sql`, `apps/engine/src/outreach/`). See `docs/CLOUTLABS_OUTREACH.md`.
