# Operations and production runbook

This is the end-to-end guide for running and deploying Data Janitor. Commands are written for a fresh checkout
and for the current live setup.

## 1. Prerequisites

- Node.js 24 or newer (`node -v`).
- pnpm 10 via Corepack or `npx --yes pnpm@10`. On the current machine the global `pnpm` shim is broken, so
  use `npx --yes pnpm@10` locally.
- A Neon account (free plan, no card).
- A Cloudflare account (free plan) with Wrangler logged in (`npx wrangler whoami`). If the account has more
  than one Cloudflare account, set `CLOUDFLARE_ACCOUNT_ID` for every Wrangler command.
- Optional: a GitHub repository for scheduled runs.
- Optional: Socrata app token `SODA_APP_TOKEN` for higher rate limits.

## 2. Environment variables

| Variable | Where | Needed for | Notes |
| --- | --- | --- | --- |
| `DATABASE_URL` | `.env` (local), GitHub Actions secret | `migrate`, `pipeline`, local Worker | Use the Neon **pooled** string for the CLI/local Worker. |
| `SODA_APP_TOKEN` | `.env`, GitHub secret | pipeline | Optional. |
| `NYC311_LOOKBACK_DAYS` | `.env`, CI env | incremental mode | Default 3. Re-fetch window to pick up updates. |
| `SYNC_WINDOW_DAYS` | `.env`, CI env | pipeline | Default 90. Days of detail rows kept in Neon silver. |
| `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` | `apps/worker/.dev.vars` | local Hyperdrive emulation | Only used if you enable the Hyperdrive binding locally. |
| `ALLOWED_ORIGIN` | `apps/worker/wrangler.toml` `[vars]` | Worker CORS | Comma-separated browser origins. Production: the Pages origin. |
| `VITE_API_URL` | build env for web | static dashboard | Example: `https://janitor-api.adeep8961.workers.dev/api`. |

`.env` and `apps/worker/.dev.vars` are gitignored. Never commit them.

## 3. Create the database and load data

### 3.1 Create a Neon project

Console path: create a project, choose a region, copy the **pooled** connection string (`-pooler` in the host).

CLI path (signed in with `neonctl auth`):

```bash
npx --yes neonctl projects create --name data-janitor --region-id aws-us-east-1 -o json
npx --yes neonctl connection-string --project-id <project-id> --pooled
```

Current project: `data-janitor` (`broad-waterfall-83658554`, `aws-us-east-1`).

Put the pooled string in `.env`:

```bash
cp .env.example .env
# edit DATABASE_URL, NYC311_LOOKBACK_DAYS, SYNC_WINDOW_DAYS
```

### 3.2 Apply schema

```bash
npx --yes pnpm@10 migrate
```

This applies `db/migrations/*.sql` in order inside transactions and records them in
`meta.schema_migrations`. It is safe to run again; applied files are skipped.

### 3.3 Pipeline commands

Run from the repo root. A standalone `--` is accepted and ignored by the CLI.

| Command | What it does | Writes to Postgres |
| --- | --- | --- |
| `pnpm pipeline -- --backfill` | Full history walk with the `:id` cursor. Resumes from the saved cursor. | Yes, page by page |
| `pnpm pipeline -- --backfill --limit 50000` | Bounded test page. | Yes |
| `pnpm pipeline -- --incremental` | Fetch `created_date >= watermark - lookback` and upsert. Requires `backfill_done = true`. | Yes |
| `pnpm pipeline -- --reset --backfill` | Truncate silver/gold/dims/rejects, clear the cursor, then start backfill from the beginning. | Yes (destructive) |
| `pnpm pipeline -- --file data/samples/nyc311-sample.json` | Load a local JSON array. Re-loading is idempotent. | Yes |
| `pnpm pipeline -- --file data/samples/nyc311-sample.json --dry-run` | Clean only, print summary and samples. | No |
| `pnpm pipeline -- --dry-run --limit 250` | Fetch and clean latest 250 live rows. | No |
| `pnpm pipeline -- --help` | Show flags. | No |
| `pnpm pipeline -- --dataset example-events --file data/samples/events.csv` | Load a CSV with another manifest. | Yes |
| `pnpm pipeline -- --dataset <id> --backfill` | Backfill any Socrata manifest in `datasets/<id>.json`. | Yes |

All commands accept `--dataset <id|manifest.json>` (default from `DATASET` or `nyc311`). The manifest drives
source, cleaning rules, dimensions, and gold aggregation; see `docs/datasets.md`.

### Generic-table rollout (branch `feat/data-agnostic`)

Migration `0002_generic_datasets.sql` adds generic tables beside the legacy NYC tables. Rollout order:

1. Merge the PR, run `pnpm migrate`.
2. Stop any old-code backfill.
3. Deploy the new Worker and Pages build.
4. Reload datasets into the generic tables (`--reset` once, then `--backfill` for NYC).
5. Verify `/api/datasets`, the dashboard selector, and totals. Drop legacy tables in a later migration.

Useful flags: `--limit N`, `--page-size N` (max 50000), `--lookback-days N`, `--window-days N`,
`--out-dir DIR`, `--keep-raw`.

Notes:

- Backfill logs one line per page to stderr: `[backfill] page N: +50000 rows, +50000 added, total ...`.
- The run is resumable. Stop it at any time; run `--backfill` again to continue.
- If a run fails, `meta.pipeline_runs` gets a `failed` row with notes. Committed pages stay committed.
- The current live backfill started on 2026-12-24 at 18:08 UTC. Check progress with:

```sql
SELECT COALESCE(sum(request_count), 0) AS loaded_rows FROM gold.daily_totals;
SELECT status, started_at, finished_at, rows_extracted FROM meta.pipeline_runs ORDER BY started_at DESC LIMIT 3;
SELECT backfill_done, backfill_row_id, watermark, updated_at FROM meta.ingest_state;
```

## 4. Local development

```bash
npx --yes pnpm@10 install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # set DATABASE_URL
npx --yes pnpm@10 dev:worker                             # http://127.0.0.1:8787
npx --yes pnpm@10 dev:web                                # http://127.0.0.1:5173
```

- The Worker dev script uses `apps/worker/wrangler.local.toml`, which has **no Hyperdrive binding**.
  Wrangler's local Hyperdrive emulation only accepts a local Postgres URL, so local dev connects to Neon
  with `DATABASE_URL` directly. Production uses `wrangler.toml` with the Hyperdrive binding.
- Vite proxies `/api` to `http://127.0.0.1:8787` in dev. The web app defaults `VITE_API_URL` to `/api`.
- Local Worker CORS allows the two localhost origins in `.dev.vars`.

Checks:

```bash
npx --yes pnpm@10 typecheck
npx --yes pnpm@10 test
npx --yes pnpm@10 --filter @janitor/web build
```

## 5. Deploy the Worker

One-time setup:

1. Create a Hyperdrive config with the **direct** Neon connection string (turn pooling off; Hyperdrive pools
   connections itself):

```bash
DIRECT=$(npx --yes neonctl connection-string --project-id broad-waterfall-83658554)
cd apps/worker
npx --yes wrangler hyperdrive create janitor-db --connection-string="$DIRECT"
```

Current config: `janitor-db`, id `c6ba94e823664535a97c47c40293ec21`. Put that id under `[[hyperdrive]]` in
`apps/worker/wrangler.toml`.

2. Set `ALLOWED_ORIGIN` in `apps/worker/wrangler.toml` to the Pages origin (comma-separated allowed).

Deploy:

```bash
cd apps/worker
CLOUDFLARE_ACCOUNT_ID=<account-id> npx --yes wrangler deploy
```

Current URL: `https://janitor-api.adeep8961.workers.dev`.

Notes:

- The Worker does not need a `DATABASE_URL` secret in production; it uses the `HYPERDRIVE` binding.
- `nodejs_compat` is enabled for `pg` sockets.
- `[observability] enabled = true` writes Worker logs to Cloudflare.
- The account has two Cloudflare accounts; always pass `CLOUDFLARE_ACCOUNT_ID` for non-interactive commands.
  The current deploy target is the first account (`Adeep8961@gmail.com's Account`).

## 6. Deploy the dashboard

One-time setup:

```bash
cd apps/web
CLOUDFLARE_ACCOUNT_ID=<account-id> npx --yes wrangler pages project create data-janitor --production-branch main
```

Deploy with the API URL baked in at build time:

```bash
cd apps/web
VITE_API_URL=https://janitor-api.adeep8961.workers.dev/api npx --yes pnpm@10 --filter @janitor/web build
CLOUDFLARE_ACCOUNT_ID=<account-id> npx --yes wrangler pages deploy dist --project-name data-janitor --branch main
```

Current URL: `https://data-janitor-6bu.pages.dev`.

After the first Pages deploy, set the Worker `ALLOWED_ORIGIN` to that origin and redeploy the Worker.

## 7. Scheduled runs with GitHub Actions

Branch guardrails (ruleset `main-pr-only`) block direct pushes to `main`. All changes go through a PR with
a green `checks` run, then merge by squash. No approval is required. `.github/workflows/ci.yml` runs
typecheck, tests, and the web build on every PR and push to `main`. `.github/workflows/auto-merge.yml`
enables squash auto-merge when a PR opens or updates.

Workflow: `.github/workflows/pipeline.yml`.

- Runs daily at 06:17 UTC and on manual dispatch.
- Manual inputs: `mode` (`incremental` or `backfill`) and optional `limit`.
- Steps: checkout, setup pnpm and Node 24, `install --frozen-lockfile`, `typecheck`, `test`, `migrate`, then
  the pipeline.

To activate it:

1. Create a GitHub repository and push this repo.
2. Add repository secrets: `DATABASE_URL` (required) and `SODA_APP_TOKEN` (optional).
3. Run the workflow once manually with `mode=incremental` to confirm. The first scheduled run needs the
   backfill marked done; complete or run `--backfill` until `meta.ingest_state.backfill_done = true`.

Until then, run the daily incremental from any machine with `.env`:

```bash
npx --yes pnpm@10 pipeline -- --incremental
```

## 8. Verification checklist

```bash
curl -s https://janitor-api.adeep8961.workers.dev/api/health
curl -s https://janitor-api.adeep8961.workers.dev/api/overview
curl -s "https://janitor-api.adeep8961.workers.dev/api/daily?days=60"
curl -s https://janitor-api.adeep8961.workers.dev/api/boroughs
curl -s "https://janitor-api.adeep8961.workers.dev/api/top-problems?limit=10"
curl -s "https://janitor-api.adeep8961.workers.dev/api/runs?limit=10"
```

- Dashboard loads at the Pages URL and shows numbers.
- CORS: an `OPTIONS` preflight from the Pages origin returns 204 with `Access-Control-Allow-Origin` set to the
  Pages origin. A request from another origin gets no allow header.
- SQL sanity check:

```sql
SELECT COALESCE(sum(request_count), 0) FROM gold.daily_totals;
SELECT COALESCE(sum(request_count), 0) FROM gold.daily_requests;
SELECT COALESCE(sum(request_count), 0) FROM gold.borough_requests;
SELECT COALESCE(sum(request_count), 0) FROM gold.problem_totals;
```

All four sums should match.

- Load test: `LOAD_TEST_REQUESTS=120 LOAD_TEST_CONCURRENCY=12 node scripts/load-test.mjs`

## 9. Observability and quotas

- Pipeline: `meta.pipeline_runs` (status, counts, notes), `meta.ingest_state` (cursor, watermark), and stderr
  progress lines.
- API: Worker logs in Cloudflare (`wrangler tail` or the dashboard), plus `/api/health`.
- Database: Neon console for storage, compute, and slow queries.
- Free limits (December 2026): Neon Free 1 GB storage and 100 CU-hours/month; Workers Free 100k requests/day
  and 10 ms CPU; Hyperdrive Free 100k queries/day; Pages Free 500 builds/month.
- The load test makes one database query per request. Keep load tests small on the free plan and check quota
  use first.

## 10. Runbook

| Situation | Action |
| --- | --- |
| Backfill stopped | Run `pnpm pipeline -- --backfill` again. It resumes from `meta.ingest_state.backfill_row_id`. |
| Backfill finished but incremental is blocked | Check `meta.ingest_state.backfill_done`. If false, run `--backfill` until it finishes. |
| Need to rebuild from zero | Run `--reset --backfill` (destructive: clears silver, gold, dims, rejects, cursor). |
| Incremental ran but data is stale | Check `NYC311_LOOKBACK_DAYS` and the latest run notes in `meta.pipeline_runs`. |
| Worker returns 503 `DATABASE_URL is not configured` | Check the Hyperdrive binding in `wrangler.toml` and that the Worker was deployed after adding it. |
| Dashboard shows "API not connected" or CORS error | Check `ALLOWED_ORIGIN` equals the Pages origin and that the Worker was redeployed. Browser caches responses for 60s; hard reload. |
| Wrangler refuses remote Neon for local Hyperdrive | Use the local dev script (`wrangler.local.toml`), or point Hyperdrive at a local Postgres. |
| `pg` SSL warning about `sslmode=require` | Harmless today. To pin current behavior, add `uselibpqcompat=true` to the URL, or use `sslmode=verify-full`. |
| Cloudflare has multiple accounts | Pass `CLOUDFLARE_ACCOUNT_ID=<account-id>` to every Wrangler command. |
| Need to rotate the database password | Rotate in Neon, update `.env`, `.dev.vars`, GitHub secret, and `wrangler hyperdrive update` with the new direct string. |
| Roll back Pages | `wrangler pages deployment list --project-name data-janitor`, then redeploy the previous asset set or revert the build and deploy again. |
| Roll back Worker | Deploy the previous commit with `wrangler deploy`, or use `wrangler rollback` if available in your Wrangler version. |

## 11. Production hardening checklist

- [ ] Create a read-only Neon role for the Worker (SELECT on `silver`, `gold`, `meta` only) and update the
      Hyperdrive connection string to that role.
- [ ] Add alerting on `/api/health` and on failed runs in `meta.pipeline_runs`.
- [ ] Push the repo and enable the GitHub Actions workflow with secrets.
- [ ] Add Worker tests against a Neon branch.
- [ ] Add a `Cache-Control`/CDN caching decision: currently JSON is marked `max-age=60`, but every request
      still reaches the Worker and database.
- [ ] Add a custom domain and tighten `ALLOWED_ORIGIN` to it.
- [ ] Decide what to do with rejected payloads when they grow (retention policy).
