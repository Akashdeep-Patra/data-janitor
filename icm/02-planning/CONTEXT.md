# Planning

## Approach
Incremental batch ELT with DuckDB SQL and one serving database, in TypeScript on Node 24.

1. Extract: page NYC 311 from Socrata in 50k-row pages. Backfill walks `:id` keyset cursor; incremental
   fetches `created_date >= watermark - lookbackDays` with offset paging. Retries with backoff.
2. Clean: `pipeline/src/transform.ts` loads each page into DuckDB and applies SQL rules: required fields,
   placeholder nulling, whitespace/case normalization, `America/New_York` timestamp conversion, ZIP and
   coordinate validation with repairs, `closed_date < created_date` repair, dedupe keeping the last row.
   Rejects carry reasons and payload.
3. Load: `pipeline/src/load.ts` runs one Postgres transaction per page: `COPY` accepted rows into a temp
   table, upsert the recent window into `silver.service_requests`, add gold counts only for newly inserted
   keys (`xmax = 0`), insert rejected rows (deduped), commit. Then save cursor/watermark in
   `meta.ingest_state`. Raw page JSON is deleted unless `--keep-raw`.
4. Serve: Cloudflare Worker (Hono + `pg`) reads silver/gold/meta through Hyperdrive; short-lived pool per
   request, closed in `finally`. Local dev uses `wrangler.local.toml` without Hyperdrive and
   `DATABASE_URL`.
5. Show: Cloudflare Pages + Vite + React + TanStack Query + Recharts; one dashboard page with quality and
   recent runs.

## Stack decisions (details in `docs/research.md`)
- Neon free Postgres (1 GB, 100 CU-hours, no card): gold aggregates for all history + 90-day silver window.
- Workers + Pages free tiers; R2 skipped (payment method required).
- TypeScript + DuckDB SQL chosen after measuring CPU (1.81 s per 50k dry-run) vs network time; Python, Go,
  Rust rejected for toolchain, bindings, or maintenance cost.
- Hyperdrive from day one with the **direct** Neon connection string; Worker uses `pg`, not the HTTP driver.
- No orchestration tool or dbt; SQL migrations + small runner, GitHub Actions cron for incremental.

## Steps
- Done: Neon created and migrated, Worker + Pages deployed, CORS verified, docs written, load tests run.
- In progress: full backfill in background (checkpointed per page).
- Next: let backfill finish, rerun load tests on final data, push repo and set `DATABASE_URL` secret, add a
  read-only Neon role for the Worker, optional Worker tests on a Neon branch.

## Trade-offs
- 90-day silver window instead of full history in Postgres; full-history detail is not queryable in Neon.
- One transaction per page + cursor after commit: at-least-once fetch on crash, made safe by idempotent keys.
- Gold counts only on insert: lookback updates to closed dates do not move gold counts.
- Free scheduler is GitHub Actions, so freshness depends on CI being active.
