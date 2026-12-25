# Performance and load test report

All final numbers were measured on **2026-12-24 and 2026-12-25 UTC** against the live system with the full
NYC 311 dataset loaded. Earlier checks during the backfill are marked as such. These are observations from a
small free-tier setup, not a capacity limit.

## 1. Test setup

| Item | Value |
| --- | --- |
| Source | NYC 311 Service Requests (`erm2-nwe9`), total 23,585,326 rows at source |
| Local machine | macOS (darwin), Node 24.19.0 |
| Clean engine | DuckDB via `@duckdb/node-api@2.0.1-r.2`, in memory |
| Serving DB | Neon Free Postgres, project `data-janitor`, `aws-us-east-1` |
| API | Cloudflare Worker `janitor-api.adeep8961.workers.dev` with Hyperdrive `janitor-db` |
| Dashboard | Cloudflare Pages `data-janitor-6bu.pages.dev` |
| Load client | Node `fetch` from this machine, `cache-control: no-cache`; no CDN caching in front of the Worker |

## 2. Correctness checks

| Check | Result |
| --- | --- |
| Manifest validation (`pnpm validate`) | All manifests valid (NYC 311, Chicago 311, example events, example inventory) |
| Unit tests (`pnpm test`) | Pipeline transform, source adapters, manifest, Worker routes, and web helpers pass |
| Database integration tests (Postgres 17 in CI) | Load, reload idempotency, gold totals, and reject dedupe pass |
| Duplicate-agency-name regression test | Passes |
| Live bounded load, Chicago 311 | 2,000 extracted, 2,000 accepted, 0 rejected, 0 repairs |
| Full NYC 311 backfill | 23,585,284 clean rows; 42 rejects out of 23,585,326 source rows (99.9998% accepted) |
| Final NYC backfill segment (batch `0f226616-8ab5-4e74-9fd4-6b38381580c4`) | 60 pages, 2,985,326 rows extracted and accepted, 0 rejects, 0 duplicates, repairs: 1,741 `closed_at`, 2 `zip` |
| Gold totals | `gold.daily_counts` and each of the three `gold.dimension_counts` dimensions sum to 23,585,284 |
| Gold dimension values | 21 agencies, 6 boroughs, 261 problem types; 2,549 days (2019-12-31 to 2026-12-22 local) |
| 90-day silver window | 979,534 rows, 2026-09-25 to 2026-12-23 UTC |
| Run health | All 15 runs in the last 24 hours succeeded; `/api/health` reports `ok: true`, `stale: false` |

`pnpm typecheck` and `pnpm build` pass for pipeline, Worker, and web.

## 3. Pipeline throughput on real data

### 3.1 Dry-run of one 50,000-row page (early sample, fetch + DuckDB clean, no DB write)

Command: `tsx src/cli.ts --dry-run --limit 50000`

| Metric | Value |
| --- | --- |
| Wall time | 11.16 s |
| CPU time | 1.47 s user + 0.34 s system = 1.81 s |
| Rows | 50,000 extracted, 50,000 accepted, 0 rejected, 0 duplicates |
| Repairs | 53 `closed_at` values earlier than created time set to `NULL` |

Most of the wall time is network wait on Socrata and starting Node. Host CPU work is small because the
cleaning runs inside DuckDB's native engine.

### 3.2 First live backfill page (early sample, fetch + clean + Postgres load)

Command: `pnpm pipeline -- --backfill --limit 50000` (includes cold starts)

| Metric | Value |
| --- | --- |
| Wall time | 43.73 s |
| CPU time | 3.61 s user + 0.83 s system = 4.44 s |
| Rows | 50,000 extracted, 50,000 accepted, 50,000 added |

### 3.3 Steady-state backfill throughput (early measurement during the full backfill)

Measured by reading `sum(record_count)` from `gold.daily_counts` for `nyc311`, waiting, and reading again:

| Metric | Value |
| --- | --- |
| Window | 65 s |
| Rows added | 1,700,540 → 1,900,540 = **+200,000 rows** (4 pages of 50,000) |
| Throughput | **~3,065 rows/second**, **~183,914 rows/minute** |

### 3.4 Final resumed backfill segment (measured end to end)

The backfill ran in several resumed segments because the local machine went offline and stopped the
process. Each resume continued from the saved cursor with no `--reset`.

| Metric | Value |
| --- | --- |
| Batch | `0f226616-8ab5-4e74-9fd4-6b38381580c4` |
| Window | 23:19:59 → 23:39:36 UTC (19 min 37 s) |
| Rows loaded | 2,985,326 rows in 60 pages of 50,000 or fewer |
| Throughput | **~2,536 rows/second**, **~152,160 rows/minute** |
| Rejects / duplicates | 0 / 0 |
| Repairs | 1,741 `closed_at`, 2 `zip` |

At about 2,500 rows/second, 23.6M rows is about 9,400 seconds, or **about 2.6 hours** of active load
across 472 full pages. Resumed segments add a little startup time.

### 3.5 Final database size and shape

| Table | Size | Rows |
| --- | --- | --- |
| `silver.records` (90-day window) | 489 MB | 979,534 (NYC 311) |
| `gold.daily_counts` | 424 kB | 2,549 days for NYC 311 |
| `gold.dimension_counts` | 144 kB | 288 dimension values for NYC 311 |
| `silver.rejects` | 104 kB | 45 total (42 NYC 311) |
| `meta.datasets` | 72 kB | 4 datasets |
| `meta.pipeline_runs` | 64 kB | 15 runs in 24 hours |
| `meta.ingest_state` | 64 kB | 1 row per dataset |
| **Whole database** | **498 MB** | — |

The database stays small because it stores aggregates and only the recent 90-day detail window, not full
history. 498 MB is well inside the Neon Free 1 GB storage limit, with about half the limit free.

## 4. API read-load tests

`scripts/load-test.mjs` reads the dataset list, picks `LOAD_TEST_DATASET` (else the first registered
dataset), and sends `GET` requests to six routes for that dataset:

- `/api/health`
- `/api/datasets`
- `/api/overview?dataset=<id>`
- `/api/daily?dataset=<id>&days=365`
- `/api/dimension?dataset=<id>&name=<first dimension>&limit=10`
- `/api/runs?dataset=<id>&limit=10`

Every request goes through the public Worker → Hyperdrive → Neon path. Each test sends one warm-up request
per route, then runs the measured requests. Latency is measured from this machine to the public edge and
back, so it includes network time. A `no-cache` request header was sent, but the Worker does not use
Cloudflare's cache API, so queries still hit Neon.

### 4.1 Final run on Chicago 311 — concurrency 12, 120 measured requests

Run at 2026-12-24T23:56:42 UTC, 2,000 Chicago rows loaded.

| Metric | Value |
| --- | --- |
| Requests | 120 (20 per route), 0 errors |
| Wall time | 3.3 s |
| Throughput | 36.9 requests/second |
| p50 | 133.5 ms |
| p95 | 826.4 ms |
| p99 | 1,258.4 ms |
| Max | 1,304.4 ms |

### 4.2 Final run on NYC 311 (full 23.6M-row dataset) — concurrency 12, 120 measured requests

Run at 2026-12-25T00:16:12 UTC.

| Metric | Value |
| --- | --- |
| Requests | 120 (20 per route), 0 errors |
| Wall time | 3.5 s |
| Throughput | 34.5 requests/second |
| p50 | 137.9 ms |
| p95 | 831.1 ms |
| p99 | 1,230.3 ms |
| Max | 1,298.3 ms |

Per-route results for NYC 311:

| Route | p50 | p95 | p99 | Errors |
| --- | --- | --- | --- | --- |
| `/api/health` | 363.0 ms | 590.4 ms | 831.7 ms | 0 |
| `/api/datasets` | 115.1 ms | 537.1 ms | 545.4 ms | 0 |
| `/api/overview?dataset=nyc311` | 127.0 ms | 1,230.3 ms | 1,298.3 ms | 0 |
| `/api/daily?dataset=nyc311&days=365` | 137.6 ms | 795.0 ms | 810.4 ms | 0 |
| `/api/dimension?dataset=nyc311&name=agency&limit=10` | 131.4 ms | 780.8 ms | 802.1 ms | 0 |
| `/api/runs?dataset=nyc311&limit=10` | 117.3 ms | 813.3 ms | 1,169.5 ms | 0 |

### 4.3 Earlier baseline runs (during the backfill, smaller data)

| Run | Data | Requests | Errors | p50 | p95 | p99 |
| --- | --- | --- | --- | --- | --- | --- |
| Concurrency 12 | ~2.15M rows | 240 (+6 warm-up) | 0 | 119.5 ms | 569.2 ms | 704.5 ms |
| Concurrency 24 | ~2.65M rows | 480 (+6 warm-up) | 0 | 116.3 ms | 558.5 ms | 796.8 ms |

Those runs used the legacy routes from the first proof (`/api/boroughs`, `/api/top-problems`). The current
script uses the generic dataset routes shown above.

### 4.4 Cold start after idle

Measured at 2026-12-25T00:15 UTC, after the API and database were idle for about 18 minutes (Neon compute
suspended).

| Request | Result | Time |
| --- | --- | --- |
| First `/api/overview?dataset=nyc311` after idle | HTTP 200 | **2,139 ms** |
| Next `/api/overview?dataset=nyc311` (warm) | HTTP 200 | 117 ms |
| `/api/health` | HTTP 200 | 605 ms |
| Dashboard HTML (`https://data-janitor-6bu.pages.dev/`) | HTTP 200 | 492 ms |

The first request after idle takes about 2 seconds longer because Neon compute must wake. The next request
on the same route is back to normal warm latency.

### 4.5 Reading the results

- Typical warm latency is about 0.13 s at p50, with long-tail requests around 0.8 s at p95 and up to ~1.3 s
  at p99/max.
- No request failed in any run.
- The full NYC 311 dataset has almost the same latency as the small Chicago dataset: the API reads small
  gold aggregates, not 23.6M rows.
- The load was small (about 120–480 requests per run). It shows the path works under concurrent readers and
  gives a baseline. It does not prove a maximum capacity.
- Neon Free compute is small and scales to zero. The first query after idle can be slower (see 4.4).
- Do not run large stress tests on the free tier without checking limits: Workers Free allows 100k
  requests/day and Hyperdrive Free allows 100k queries/day; each load-test request uses about one query.

## 5. What was not tested

- Write load during an incremental run (status and closure updates in the lookback window).
- A full Chicago 311 backfill (15.2M rows at source); only a bounded 2,000-row live load was done.
- Multi-region clients; all tests ran from one machine in India against Cloudflare's edge and Neon in
  `us-east-1`.
- Browser rendering time on mobile devices in this report.
- Load above concurrency 24 or above 480 measured requests in the final setup.
- Neon compute limits (CU-hours) over a full month.
- Cloudflare CDN cache rules: the account has no zone, so every request reaches the Worker and Neon.

## 6. How to repeat the tests

Read-load test:

```bash
# default: 240 requests, concurrency 12, live API, first registered dataset
node scripts/load-test.mjs

# NYC 311 with a fixed size
LOAD_TEST_DATASET=nyc311 LOAD_TEST_REQUESTS=120 LOAD_TEST_CONCURRENCY=12 node scripts/load-test.mjs

# local target
API_ORIGIN=http://127.0.0.1:8787 LOAD_TEST_REQUESTS=120 LOAD_TEST_CONCURRENCY=12 node scripts/load-test.mjs
```

Cold-start check (wait at least 5 minutes with no queries first):

```bash
node --input-type=module <<'EOF'
const url = 'https://janitor-api.adeep8961.workers.dev/api/overview?dataset=nyc311';
for (const label of ['first', 'second']) {
  const t0 = performance.now();
  const res = await fetch(url, { cache: 'no-store' });
  await res.text();
  console.log(label, res.status, Math.round(performance.now() - t0), 'ms');
}
EOF
```

Pipeline throughput (live backfill delta):

```bash
node --input-type=module <<'EOF'
process.loadEnvFile('.env');
const { default: pg } = await import('./pipeline/node_modules/pg/lib/index.js');
const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
const get = async () => Number((await c.query("SELECT COALESCE(sum(record_count),0)::bigint AS n FROM gold.daily_counts WHERE dataset_id='nyc311'")).rows[0].n);
const a = await get(); const t0 = Date.now();
await new Promise((r) => setTimeout(r, 65000));
const b = await get(); const secs = (Date.now() - t0) / 1000;
console.log({ rows_per_sec: Math.round((b - a) / secs), rows_per_min: Math.round((b - a) / (secs / 60)), delta: b - a });
await c.end();
EOF
```

Correctness and totals:

```sql
SELECT COALESCE(sum(record_count), 0) FROM gold.daily_counts WHERE dataset_id = 'nyc311';
SELECT dimension, COALESCE(sum(record_count), 0) FROM gold.dimension_counts
  WHERE dataset_id = 'nyc311' GROUP BY dimension;
SELECT count(*) FROM silver.records WHERE dataset_id = 'nyc311';
SELECT count(*) FROM silver.rejects WHERE dataset_id = 'nyc311';
SELECT pg_size_pretty(pg_database_size(current_database()));
```

## 7. Baseline summary

| Area | Measured baseline |
| --- | --- |
| Full NYC 311 backfill | 23,585,284 clean rows; 42 rejects; `backfill_done = true` |
| Final backfill segment throughput | ~2,536 rows/s (60 pages, 2,985,326 rows) |
| Early steady-state throughput | ~3,065 rows/s |
| Single page (50k) dry-run | 11.16 s wall, 1.81 s CPU |
| API p50 / p95 / p99 (NYC 311) | 137.9 ms / 831.1 ms / 1,230.3 ms |
| API p50 / p95 / p99 (Chicago 311) | 133.5 ms / 826.4 ms / 1,258.4 ms |
| API errors | 0 across all load runs |
| Cold start (first overview after idle) | 2,139 ms; next request 117 ms |
| Database size after 23.6M rows | 498 MB (of 1 GB free) |
| Dashboard HTML | HTTP 200 in 492 ms |
