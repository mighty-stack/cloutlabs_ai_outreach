# CloutLabs Outreach Engine

The engine runs a NestJS API and a BullMQ worker for CloutLabs creator-to-brand outreach. The API
serves staff sign-in, site-key authenticated creator/brand operations, partner webhooks, public email
hooks, and the staff console. The worker plans matches, drafts and sends outreach, processes replies,
and runs shared housekeeping.

Configuration is validated at startup in `src/config/config.ts`. See [the outreach guide](../../docs/CLOUTLABS_OUTREACH.md)
for the product flow and [the API reference](../../docs/CLOUTLABS_API.md) for routes.

## Run locally

The repository-level dev runner starts local PostgreSQL (pgvector) and Redis containers, applies
migrations/seeds, and starts the API and worker:

```bash
npm ci
npm run dev
```

The API is available at `http://localhost:3000`; check `http://localhost:3000/v1/health`. Local email
uses the console driver, so no message is sent. Optional provider credentials can be supplied through
the runner's `.dev/keys.env` file. Outreach remains disabled until `OUTREACH_ENABLED=true`, and its
database kill switch starts enabled.

For manual execution, provide `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and `AUTH_PEPPER`; run
`npm run build` and `npm run migrate -- --seed` from this workspace before starting `npm start` and
`npm run start:worker`. Database credentials and external provider keys belong in environment
variables, not source files.

## Commands

| Command | What it does |
|---|---|
| `npm run build` | Compile the engine to `dist/` |
| `npm start` / `npm run start:worker` | Run the API / worker |
| `npm run migrate -- --seed` | Apply pending migrations and refresh reference seeds |
| `npm test` | Run integration tests against PostgreSQL and Redis; see `test/README.md` |
| `npm run typecheck` | Type-check source and tests |
| `npm run db:types` | Regenerate `src/db/schema.ts` from `DATABASE_URL` |

`npm test` recreates the dedicated `cloutlabs_test` database. Do not configure it to use a database
containing data you need.

## Main areas

```
src/
  auth/          email-code sign-in, staff roles, sessions and site-key auth
  common/        errors, validation, crypto, email helpers and idempotency
  config/        validated environment configuration
  db/            PostgreSQL/Kysely access and row-level site isolation
  outreach/      creators, brands, matching, drafting, sending, replies and staff tools
  partner/       signed webhook endpoint management and delivery
  queues/        BullMQ queues and defaults
  maintenance/   shared cleanup jobs
  main.ts        API entry point
  worker.ts      worker entry point
  migrate.ts     database migrator
```

## Deployment

CI builds the API and worker images. Follow [the infrastructure guide](../../infra/README.md) for
deployment and backup procedures. Migration `0011_remove_ijobs_product.sql` removes legacy tables
and data: before applying it to any database with existing data, make and verify a restorable backup
and test the migration against a restored copy.
