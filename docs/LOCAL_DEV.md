# Running the engine on your own computer

## You need
- **Node 22 or newer** (`node --version`).
- **Docker Desktop**, running. The engine needs PostgreSQL (with pgvector) and Redis; the script starts both in containers.
  No Docker? Use a GitHub Codespace instead (the `.devcontainer` folder sets everything up).

## Run it
From the folder that contains `package.json`:

```
npm install            # first time only
npm run dev
```

The first run builds the engine, creates the local database, applies the migrations (including `0009_outreach.sql`),
and starts the API on http://localhost:3000 and the background worker. Check http://localhost:3000/v1/health.

| Command | What it does |
|---|---|
| `npm run dev` | Start everything |
| `npm run dev -- --build` | Rebuild first (after changing code) |
| `npm run dev -- --reset` | Wipe the local database and start fresh |
| `npm run dev -- --send-on` | Turn the outreach kill switch OFF locally |
| Ctrl+C | Stop the apps (the database containers keep running; `docker stop cloutlabs-pg cloutlabs-redis`) |

Local mode prints emails in the terminal instead of sending them, turns texts and payments off, and does not fetch job listings.
Optional keys (for example `GROQ_API_KEY=...`, which the AI drafting needs) go in `.dev/keys.env`.

## Don't use
`npm run dev` inside `apps/engine` (it uses `&`, which does not work in Windows' command prompt, and it needs settings the script provides).
The old i-jobs website has been removed. The only screen is the CloutLabs Outreach Console at http://localhost:3000/v1/console/ (staff sign-in).

## Try the outreach agent locally
Open the console at http://localhost:3000/v1/console/. To sign in, enter any email, then make that email a staff admin once (the sign-in code is printed in the terminal; the account is created on first sign-in):

`docker exec cloutlabs-pg psql -U postgres -d cloutlabs -c "INSERT INTO staff_members (user_id, role) SELECT id, 'admin' FROM users WHERE email = 'you@example.com'"`

The script also prints a local site key. With it:

1. Add a creator who has consented (the free week starts now):
   `PUT /v1/outreach/creators/test1` with `{"name":"Ada Obi","niche":"food","city":"Lagos","country":"Nigeria","consent":{"given":true,"version":"v1"}}`
2. Import a brand you control: `POST /v1/outreach/brands/import` with `{"brands":[{"name":"Test Cafe","category":"food","city":"Lagos","country":"Nigeria","contacts":[{"email":"you@yourdomain.com"}]}]}`.
   (The address needs a real mail server; use an address on a real domain.)
3. `npm run dev -- --send-on`, then wait a few minutes. The planner, drafter and sender run on timers. Without `GROQ_API_KEY` the drafter waits.
4. Emails appear in the terminal. The first 50 need staff approval (see `docs/CLOUTLABS_OUTREACH.md`); for local testing you can lower it:
   `docker exec cloutlabs-pg psql -U postgres -d cloutlabs -c "UPDATE ol_settings SET manual_review_first_n = 0"`
