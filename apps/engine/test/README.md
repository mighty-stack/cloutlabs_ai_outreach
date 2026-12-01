# Engine tests

The integration tests start the Nest app and use PostgreSQL with pgvector and Redis. Sign-in emails
use the in-memory console mailer; no real messages or provider API calls are made.

```bash
npm test                       # from apps/engine
npx jest test/auth.spec.ts     # one file
npx jest -t "creates the account" # one test by name
```

## What they need

| Setting | Default |
|---|---|
| `TEST_PG_ADMIN_URL` | `postgres://postgres@127.0.0.1:54329/postgres` (a superuser) |
| `TEST_REDIS_URL` | `redis://127.0.0.1:63799/15` |
| `TEST_APP_PASSWORD` | `app-dev-password` |

`global-setup.ts` **drops and recreates `cloutlabs_test`** on every run, applies all migrations and
seeds, and sets the CloutLabs site's test key. Do not point `TEST_PG_ADMIN_URL` at a database that
contains data you need. The app connects as `ijobs_app`, the same non-owner role used at runtime.

## Coverage

- **Authentication:** email-code sign-in, validation, code lockout and rate limits, refresh rotation,
  sign-out, and invalid tokens.
- **Idempotency:** required keys, replayed responses, changed request bodies, and separate site
  callers.
- **Outreach core:** matching, creator eligibility and consent rules, sending limits, draft checks,
  reply classification, and unsubscribe token behavior.
- **Mail safety:** refusing delivery when the configured sender/provider is unavailable.
- **Database schema:** run `npm run db:test` from the repository root for migrations, seeds, AI
  budgets, staff auth, outreach constraints, webhooks, and suppression rules.

## Helpers (`helpers.ts`)

- `startApp()` → `{ app, http, mail, admin, close }`; `admin` is a superuser pool for test setup.
- `signIn(ctx)` → a fresh user with `userId`, `access`, `refresh` and an `auth` header object.
- `flushRateLimits(ctx)` clears limiter keys between tests.
