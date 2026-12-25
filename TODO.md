# TODO — pending work

Updated 2026-12-25. Check items off as they are verified, not when they are started.

## 1. Merge and roll out the data-agnostic PR

- [x] Merge PR "Make the pipeline, storage, API and dashboard dataset-agnostic" through the PR flow (no approval needed).
- [x] After merge, run `pnpm migrate` on Neon (migration `0002_generic_datasets.sql`; applied before the merge during testing).
- [x] Deploy the new Worker and Pages dashboard (`VITE_API_URL` set, `DEFAULT_DATASET=nyc311`).
- [x] Stop the old-code backfill and reload `nyc311` into the generic tables. A full generic backfill was started with `--reset`; the old code had loaded 4.35M rows into legacy tables only.
- [x] Finish the full NYC 311 backfill (23.6M rows) with the generic pipeline. Confirm `meta.ingest_state.backfill_done = true`. Done: 23,585,284 clean rows (42 rejects of 23,585,326 source rows), latest run `succeeded` at 2026-12-24T23:39:36 UTC.
- [x] Verify the public API shows all datasets and `/api/system`; legacy NYC-specific routes are removed.
- [x] Add a follow-up migration to drop the legacy NYC tables (`silver.service_requests`, `silver.agencies`, `silver.problems`, `gold.daily_requests`, `gold.daily_totals`, `gold.borough_requests`, `gold.problem_totals`, `silver.rejected_rows`). Applied live (`0003_drop_legacy.sql`).

## 2. Dataset-agnostic follow-ups

- [x] Remove hardcoded `nyc311` defaults and NYC-shaped API aliases/fields from CLI, Worker, web app, and load test. Defaults come from env or the first registered dataset.
- [x] Support CSV and JSON/NDJSON sources from a manifest path or HTTP URL, plus snapshots with no date column, booleans, `lower` case, regex `pattern`, and `valueMap`.
- [x] Add `/api/system` and a dashboard System map: architecture flow, live dataset catalog, backfill progress, field schemas, rules, reject reasons, capabilities, and cross-dataset runs.
- [x] Store old-row keys or move cursor save inside the page transaction, so re-fetching a page older than the 90-day window cannot double-count gold totals. Cursor/checkpoint is saved in the page transaction.
- [x] Add paginated REST and Parquet source adapters; JSON/CSV URLs currently load as a single file.
- [x] Support incremental mode for CSV/JSON/REST sources by date column (currently incremental is Socrata-only).
- [x] Add `--dataset` selection to scheduled workflow inputs (`pipeline.yml` input `dataset`, default `nyc311`).
- [x] Add a manifest schema version and a `datasets validate` command (`pnpm validate`, run in CI).
- [x] Add a second real public dataset manifest (for example Chicago 311) with verified fields and a live test run. `datasets/chicago311.json`; 2,000 rows loaded with 0 rejects.
- [x] Allow multi-value or derived dimensions, and a dashboard that shows more than one bar/ranking panel. `split` fields, `bars`/`rankings` arrays, and multi-panel dashboard.

## 3. Quality, tests, and CI

- [x] Add database integration tests on a Neon branch (load, reload idempotency, gold totals, rejects dedupe). Runs in CI against Postgres 17 and was run against a temporary Neon branch.
- [x] Add Worker route tests (dataset resolution, 400/404 paths, CORS, query bounds).
- [x] Add web tests for the dataset picker and empty/error states.
- [x] Add a test for the duplicate-agency-name page that failed at row 4.2M.
- [x] Keep CI actions current: Dependabot PRs #1–#4 merged (checkout, setup-node, pnpm/action-setup, @types/node).
- [x] Add a PR CI job for the load-test script against a local or staging target (no production load in CI). `load-test` job runs the Worker locally.

## 4. Production hardening

- [x] Create a read-only Neon role for the Worker and point Hyperdrive at it (`janitor_ro`, SELECT only on silver, gold, meta).
- [x] Add alerting for `/api/health` failures and failed rows in `meta.pipeline_runs`. `.github/workflows/health-check.yml` and `scripts/check-health.mjs` open or update a GitHub issue.
- [x] Add a lightweight data freshness check to `/api/health` (`latestRunAt`, `failedRuns24h`, `runningRuns`, `stale`).
- [ ] Add a custom domain and tighten `ALLOWED_ORIGIN`. **Blocked:** the Cloudflare account has 0 zones (verified with the API). `ALLOWED_ORIGIN` stays on the Pages origin.
- [x] Decide a retention policy for `silver.rejects` and `data/raw` (90 days; raw is local-only), documented in `docs/operations.md`. Pruning is a manual SQL step.
- [ ] Add Cloudflare CDN cache rules for `/api/*` if traffic grows; responses currently send `Cache-Control: public, max-age=60`, but every request reaches the Worker and Neon. **Blocked:** needs a Cloudflare zone; the account has none.
- [x] Use a dedicated read-only Hyperdrive connection string and keep all secrets out of git. Rotate credentials if any secret is ever exposed.

## 5. Documentation and performance

- [x] Update `docs/performance.md` with final 23.6M-row numbers and cold-start latency after idle.
- [x] Add a visual review of the dashboard (desktop and mobile) with screenshots in `docs/screenshots/`, and browser checks for dataset switching, System map, default dataset, console errors, and mobile overflow.
- [x] Add brand assets: circular logo, banner, favicon, and dashboard masthead logo.
- [x] Write user-facing README, LICENSE, CONTRIBUTING.md, SECURITY.md, and updated operations docs.
- [x] Refresh `docs/architecture.md` diagrams after the legacy tables are dropped.
- [x] Add a `CONTRIBUTING.md` with the PR flow and dataset manifest guide.
- [x] Record final reflection in `icm/05-reflection/CONTEXT.md` and lessons after rollout.
