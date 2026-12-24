# Implementation

## Code structure
- `db/migrations/0001_init.sql` — schemas `silver`, `gold`, `meta`; tables and indexes.
- `pipeline/src/types.ts` — source row and run types; `SOURCE_FIELDS`, `MAX_PAGE_SIZE`.
- `pipeline/src/extract.ts` — Socrata page fetch with retries (4 attempts), backfill keyset cursor,
  incremental watermark shifts.
- `pipeline/src/transform.ts` — DuckDB SQL cleaning and quarantine; returns accepted/rejected rows and counts.
- `pipeline/src/load.ts` — per-page Postgres transaction, COPY staging, silver upsert, gold upsert (new keys),
  rejects insert, ingest state, run log, reset.
- `pipeline/src/cli.ts` — flags `--backfill`, `--incremental`, `--file`, `--dry-run`, `--limit`,
  `--page-size`, `--lookback-days`, `--window-days`, `--reset`, `--keep-raw`, `--out-dir`, `--help`.
- `pipeline/src/migrate.ts` — applies `db/migrations/*.sql` in order, records in `meta.schema_migrations`.
- `apps/worker/src/index.ts` — Hono routes: `/api/health`, `/api/overview`, `/api/daily`, `/api/boroughs`,
  `/api/top-problems`, `/api/runs`, `/api/runs/latest`; CORS allowlist; short-lived pool per route.
- `apps/worker/src/db.ts` — pool factory (Hyperdrive or `DATABASE_URL`).
- `apps/worker/wrangler.toml` — Hyperdrive binding `HYPERDRIVE` (id `c6ba94e823664535a97c47c40293ec21`),
  `ALLOWED_ORIGIN`, `nodejs_compat`, observability.
- `apps/worker/wrangler.local.toml` — local config without Hyperdrive.
- `apps/web/src/App.tsx`, `api.ts`, `styles.css` — dashboard with KPI cards, charts, quality and runs.
- `scripts/load-test.mjs` — concurrent read-load test, JSON percentiles.

## Commands
- `npx --yes pnpm@10 install`
- `npx --yes pnpm@10 migrate`
- `npx --yes pnpm@10 pipeline -- --backfill` (resumable)
- `npx --yes pnpm@10 pipeline -- --incremental`
- `npx --yes pnpm@10 pipeline -- --file data/samples/nyc311-sample.json --dry-run`
- `npx --yes pnpm@10 typecheck`, `npx --yes pnpm@10 test`, `npx --yes pnpm@10 --filter @janitor/web build`
- `npx --yes pnpm@10 dev:worker` (uses `wrangler.local.toml`), `npx --yes pnpm@10 dev:web`
- `LOAD_TEST_REQUESTS=120 LOAD_TEST_CONCURRENCY=12 node scripts/load-test.mjs`

## Conventions
- Socrata timestamps are local `America/New_York` and converted with DuckDB `AT TIME ZONE`; all stored
  timestamps are `timestamptz` (UTC instants).
- Silver excludes address, city, precinct, and narrative text.
- Rejected payloads are kept for quality review; raw page JSON is transient.
- Never commit `.env`, `.dev.vars`, or secrets.
- Cloudflare has two accounts; pass `CLOUDFLARE_ACCOUNT_ID=b70b617ebe8841171755c972a9ee4b3f` to Wrangler.

## Decisions
- Incremental upsert design replaced the early truncate-and-reload snapshot.
- `complaint_type` from the API maps to `problem` (uppercase).
- Local Worker runs without Hyperdrive because Wrangler's local emulation only accepts a local Postgres URL.
- Worker creates and closes a small pool per request (avoids cross-request socket hangs).
