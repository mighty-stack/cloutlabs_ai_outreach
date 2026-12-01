# CloutLabs Outreach Engine

The AI outreach service for CloutLabs. It contacts brands on creators' behalf: it pairs brands with creators, writes short honest
emails with AI, sends them on a safe warm-up schedule, sorts the replies, and tells the CloutLabs app when a brand is interested.
It runs beside the CloutLabs app (Steeze and klout-server), not inside it.

| What | Where |
|---|---|
| **Staff console** (review queue, replies, creators, brand import, kill switch) | `console/`, served at `/v1/console/` |
| The engine (API and background worker) | `apps/engine/`, outreach code in `apps/engine/src/outreach/` |
| Database | `db/migrations/` (shared schema, outreach schema, and legacy cleanup) |
| Connect the CloutLabs app (MERN) | `integrations/klout-server/` |
| Guides | `docs/CLOUTLABS_OUTREACH.md` (start here), `docs/CLOUTLABS_API.md`, `docs/LOCAL_DEV.md` |
| Deployment | `infra/` and `infra/cloutlabs.env.example` |

## Run it on your computer
Needs Node 22+ and Docker Desktop (running). From this folder:

```
npm install
npm run dev
```

Then open **http://localhost:3000/v1/console/**. Staff sign in with an email code (printed in the terminal while running locally).
See `docs/LOCAL_DEV.md`.

## Platform start commands
From the repository root, `npm start` starts the API and `npm run start:worker` starts the background worker.
Build first with `npm run build`; configure PostgreSQL and Redis for both processes and run migrations before starting them.

For Render, set the **Build Command** to `npm run build:render`. It installs the locked workspace
dependencies including the TypeScript compiler and type definitions needed to build, even when
Render sets `NODE_ENV=production`. Use `npm start` for the API service and `npm run start:worker`
for the worker service.

There is no standalone creator-facing website in this repository; creators use the CloutLabs app through `klout-server`.
The optional staff console is served by the engine API at `/v1/console/`.

Everything outreach-related is off until `OUTREACH_ENABLED=true`, and the kill switch starts ON.

## Where this came from
The engine reuses selected shared infrastructure from the original i-jobs codebase (queues, AI budgets, email sending, staff sign-in, site keys, and webhooks).
The i-jobs website and demo scripts were removed; this repository is CloutLabs only. The original README is kept for engine background in
`docs/ORIGIN_IJOBS_README.md`.
