# TODO — pending work

Updated 2026-12-24. Check items off as they are verified, not when they are started.

## 1. Merge and roll out the data-agnostic PR

- [x] Merge PR "Make the pipeline, storage, API and dashboard dataset-agnostic" through the PR flow (no approval needed).
- [x] After merge, run `pnpm migrate` on Neon (migration `0002_generic_datasets.sql`; applied before the merge during testing).
- [x] Deploy the new Worker and Pages dashboard (`VITE_API_URL` set, `DEFAULT_DATASET=nyc311`).
- [x] Stop the old-code backfill and reload `nyc311` into the generic tables. A full generic backfill was started with `--reset`; the old code had loaded 4.35M rows into legacy tables only.
- [ ] Finish the full NYC 311 backfill (23.6M rows) with the generic pipeline. Confirm `meta.ingest_state.backfill_done = true`.
- [x] Verify the public API shows both `nyc311` and `example-events`; legacy routes `/api/boroughs` and `/api/top-problems` are checked after rollout.
- [ ] Add a follow-up migration to drop the legacy NYC tables (`silver.service_requests`, `silver.agencies`, `silver.problems`, `gold.daily_requests`, `gold.daily_totals`, `gold.borough_requests`, `gold.problem_totals`, `silver.rejected_rows`) after a stable period.

## 2. Dataset-agnostic follow-ups

- [x] Remove hardcoded `nyc311` defaults and NYC-shaped API aliases/fields from CLI, Worker, web app, and load test. Defaults come from env or the first registered dataset.
- [x] Support CSV and JSON/NDJSON sources from a manifest path or HTTP URL, plus snapshots with no date column, booleans, `lower` case, regex `pattern`, and `valueMap`.
- [x] Add `/api/system` and a dashboard System map: architecture flow, live dataset catalog, backfill progress, field schemas, rules, reject reasons, capabilities, and cross-dataset runs.
- [ ] Store old-row keys or move cursor save inside the page transaction, so re-fetching a page older than the 90-day window cannot double-count gold totals.
- [ ] Add paginated REST and Parquet source adapters; JSON/CSV URLs currently load as a single file.
- [ ] Support incremental mode for CSV/JSON/REST sources by date column (currently incremental is Socrata-only).
- [x] Add `--dataset` selection to scheduled workflow inputs (`pipeline.yml` input `dataset`, default `nyc311`).
- [ ] Add a manifest schema version and a `datasets validate` command.
- [ ] Add a second real public dataset manifest (for example Chicago 311) with verified fields and a live test run.
- [ ] Allow multi-value or derived dimensions, and a dashboard that shows more than one bar/ranking panel.

## 3. Quality, tests, and CI

- [ ] Add database integration tests on a Neon branch (load, reload idempotency, gold totals, rejects dedupe).
- [ ] Add Worker route tests (dataset resolution, 400/404 paths, CORS, query bounds).
- [ ] Add web tests for the dataset picker and empty/error states.
- [ ] Add a test for the duplicate-agency-name page that failed at row 4.2M.
- [ ] Keep CI actions current: review and approve/close Dependabot PRs #1–#3 (checkout, setup-node, pnpm/action-setup). The Node 20 deprecation warning goes away with them.
- [ ] Add a PR CI job for the load-test script against a local or staging target (no production load in CI).

## 4. Production hardening

- [ ] Create a read-only Neon role for the Worker and point Hyperdrive at it.
- [ ] Add alerting for `/api/health` failures and failed rows in `meta.pipeline_runs`.
- [ ] Add a lightweight data freshness check (latest run age and backfill state) to `/api/health` or a separate endpoint.
- [ ] Add a custom domain and tighten `ALLOWED_ORIGIN`.
- [ ] Decide a retention policy for `silver.rejects` and `data/raw`.
- [ ] Add Worker `Cache-Control` or CDN caching strategy if traffic grows (currently every request reaches Neon).
- [ ] Rotate Neon password and Hyperdrive string if any credential was ever exposed; keep secrets out of git.

## 5. Documentation and performance

- [ ] Update `docs/performance.md` with final 23.6M-row numbers and cold-start latency after idle.
- [ ] Add a visual review of the dashboard (desktop and mobile) with screenshots.
- [ ] Refresh `docs/architecture.md` diagrams after the legacy tables are dropped.
- [ ] Add a `CONTRIBUTING.md` with the PR flow and dataset manifest guide.
- [ ] Record final reflection in `icm/05-reflection/CONTEXT.md` and lessons after rollout.
