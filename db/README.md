# CloutLabs Outreach Engine database

The engine uses PostgreSQL 16+ and pgvector. Migrations are applied in numeric order from
`db/migrations/`; reference data is in `db/seeds/`.

## Test migrations and seeds

The schema tests use PGlite (PostgreSQL compiled to WebAssembly) and need no running database:

```bash
npm run db:test
```

The suite applies every migration, runs the seeds repeatedly, and checks the outreach schema,
authentication, AI budgets, webhook tables, and suppression rules.

## Production migration safety

Migration `0011_remove_ijobs_product.sql` is destructive. It drops legacy i-jobs tables and data as
part of making the database CloutLabs-only. Before applying it to any database with data:

1. Make a full backup and verify that it can be restored.
2. Restore that backup to an isolated database.
3. Apply the migration and seeds to the restored copy.
4. Verify the retained data and application behavior before scheduling the production migration.

Do not treat the in-memory schema test as a backup, restore test, or approval to migrate production.

## Current data areas

- **Authentication and site isolation:** CloutLabs site, staff roles, email codes, sessions, and
  row-level security.
- **AI accounting:** model/task reference data and daily budget reservations.
- **Outreach:** creators, brands, public business contacts, matched batches, replies, leads, limits,
  unsubscribe tokens, and audit events.
- **Delivery:** site-scoped webhook endpoints and retryable deliveries, plus email suppressions.

The migration history retains older schema files for reproducibility. The final cleanup migration is
what removes their legacy tables from a fresh database.
