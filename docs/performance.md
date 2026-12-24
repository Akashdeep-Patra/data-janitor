# Performance and load test report

All numbers below were measured on **2026-12-24 UTC** against the live system and the real NYC 311 dataset.
The full backfill was running during the tests, so the database was growing at the same time. These are
observations from a small free-tier setup, not a capacity limit.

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

## 2. Correctness checks (done before performance tests)

| Check | Result |
| --- | --- |
| Fixture dry-run (40 real sample rows) | 40 extracted, 40 accepted, 0 rejected, 0 duplicates, 0 repairs |
| Edge-case transform test | Accepted 2 of 6; rejected 3; duplicate 1; repairs: 1 bad closed date, 1 bad ZIP, 1 bad coordinate |
| Live dry-run (`--limit 250`) | 250 extracted, 250 accepted, 0 rejected |
| Two bounded backfill pages (250 rows each) | 250 + 250 added; cursor resumed correctly |
| Fixture load, first time | 40 extracted, 40 accepted, 40 added |
| Fixture load, second time | 40 extracted, 40 accepted, **0 added** (idempotent) |
| Gold totals after those loads | 540 in all four gold tables (`daily_totals`, `daily_requests`, `borough_requests`, `problem_totals`) |

`pnpm test` runs 2 tests and both pass. `pnpm typecheck` passes for pipeline, Worker, and web.

## 3. Pipeline throughput on real data

### 3.1 Dry-run of one 50,000-row page (fetch + DuckDB clean, no DB write)

Command: `tsx src/cli.ts --dry-run --limit 50000`

| Metric | Value |
| --- | --- |
| Wall time | 11.16 s |
| CPU time | 1.47 s user + 0.34 s system = 1.81 s |
| Rows | 50,000 extracted, 50,000 accepted, 0 rejected, 0 duplicates |
| Repairs | 53 `closed_date` values earlier than `created_date` set to `NULL` |

Most of the wall time is network wait on Socrata and starting Node. Host CPU work is small because the
cleaning runs inside DuckDB's native engine.

### 3.2 First live backfill page (fetch + clean + Postgres load)

Command: `pnpm pipeline -- --backfill --limit 50000` (early test, includes cold starts)

| Metric | Value |
| --- | --- |
| Wall time | 43.73 s |
| CPU time | 3.61 s user + 0.83 s system = 4.44 s |
| Rows | 50,000 extracted, 50,000 accepted, 50,000 added |

### 3.3 Steady-state backfill throughput (measured live during the full backfill)

Measured by reading `sum(request_count)` from `gold.daily_totals`, waiting, and reading again:

| Metric | Value |
| --- | --- |
| Window | 65 s |
| Rows added | 1,700,540 → 1,900,540 = **+200,000 rows** (4 pages of 50,000) |
| Throughput | **~3,065 rows/second**, **~183,914 rows/minute** |
| DB size after window | 13 MB at 1.9M rows |

Estimate (not a measured completion): 23.6M rows at 3,065 rows/s is about 7,700 s, or **about 2.1 hours**
for the full backfill, split across 472 pages of 50,000 rows.

### 3.4 Database growth while loading real data

| Loaded rows | DB size | `gold.daily_requests` rows | Days covered | Problems |
| --- | --- | --- | --- | --- |
| 50,540 | 8,544 kB | 1,099 | 80 | 156 |
| 1,500,540 | 12 MB | 27,887 | 585 | 206 |
| 2,150,540 | 14 MB | 37,924 | 672 | 211 |
| 2,650,540 | 15 MB | 44,502 | 719 | ~211 |
| 2,900,540 | 15 MB | 47,783 | 743 | — |

The database stays small because it stores aggregates, not full-history rows. `silver.service_requests` held
40 rows during these snapshots because the backfill walks `:id` order, which starts with older records; recent
rows fill the 90-day detail window later in the run. This is well inside the Neon Free 1 GB storage limit.

## 4. API read-load tests

The load test sends `GET` requests to six read routes:

- `/api/health`
- `/api/overview`
- `/api/daily?days=365`
- `/api/boroughs`
- `/api/top-problems?limit=10`
- `/api/runs?limit=10`

Every request goes through the public Worker → Hyperdrive → Neon path. Each test started with one warm-up
request per route, then ran the measured requests. Latency is measured from this machine to the public edge
and back, so it includes network time. A `no-cache` request header was sent, but the Worker does not use
Cloudflare's cache API, so queries still hit Neon.

### 4.1 Run A — concurrency 12, 240 measured requests (+6 warm-up), DB ~2.15M rows

Run at 18:20:46 UTC.

| Metric | Value |
| --- | --- |
| Requests | 246 |
| Errors | 0 |
| p50 | 119.5 ms |
| p95 | 569.2 ms |
| p99 | 704.5 ms |
| Max | 914.2 ms |

### 4.2 Run B — concurrency 24, 480 measured requests (+6 warm-up), DB ~2.65M rows

Run at 18:23:07 UTC.

| Metric | Value |
| --- | --- |
| Requests | 486 |
| Errors | 0 |
| Wall time | 3.5 s |
| Throughput | 139.7 requests/second |
| p50 | 116.3 ms |
| p95 | 558.5 ms |
| p99 | 796.8 ms |
| Max | 1,023.2 ms |

Per-route p50 ranged from 112.2 ms to 118.3 ms. The heaviest route (`/api/overview`) had p95 755.2 ms and
p99 1,023.2 ms; `/api/top-problems?limit=10` had p95 370.9 ms.

Static dashboard HTML (`GET https://data-janitor-6bu.pages.dev/`): HTTP 200 in 575 ms from this machine.

### 4.3 Reproducible script check

`scripts/load-test.mjs` was verified with 60 requests at concurrency 12 at 18:24:52 UTC (DB ~2.9M rows):

| Metric | Value |
| --- | --- |
| Requests | 60 (10 per route), 0 errors |
| p50 | 128.6 ms |
| p95 | 537.8 ms |
| p99 | 588.7 ms |
| Throughput | 48.0 requests/second |

### 4.4 Reading the results

- Typical latency is about 0.12 s at p50, with long-tail requests around 0.5–0.8 s at p95/p99.
- No request failed in any run.
- The load was small (under 1,000 requests total). It shows the path works under concurrent readers and gives
  a baseline. It does not prove a maximum capacity.
- Neon Free compute is small and scales to zero. The first query after idle can be slower.
- Do not run large stress tests on the free tier without checking limits: Workers Free allows 100k
  requests/day and Hyperdrive Free allows 100k queries/day; each load-test request uses about one query.
- The backfill was writing pages during all tests. That adds background load, which makes these numbers
  slightly conservative.

## 5. What was not tested

- Final load and latency after all 23.6M rows finish loading.
- Latency after the 90-day silver window is fully populated (about 0.8–1M recent rows with indexes).
- Long-idle cold starts compared with warm reads.
- Write load during an incremental run (status and closure updates in the lookback window).
- Multi-region clients; all tests ran from one machine in India against Cloudflare's edge and Neon in
  `us-east-1`.
- Browser rendering time on mobile devices. The page was checked in the local browser pane only by its text
  and network log, not by visual review.
- Neon compute limits (CU-hours) over a full month.

## 6. How to repeat the tests

Read-load test:

```bash
# default: 240 requests, concurrency 12, live API
node scripts/load-test.mjs

# custom target and size
API_ORIGIN=http://127.0.0.1:8787 LOAD_TEST_REQUESTS=120 LOAD_TEST_CONCURRENCY=12 node scripts/load-test.mjs
```

Pipeline throughput (live backfill delta):

```bash
node --input-type=module <<'EOF'
process.loadEnvFile('.env');
const { default: pg } = await import('./pipeline/node_modules/pg/lib/index.js');
const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
const get = async () => Number((await c.query('SELECT COALESCE(sum(request_count),0)::bigint AS n FROM gold.daily_totals')).rows[0].n);
const a = await get(); const t0 = Date.now();
await new Promise((r) => setTimeout(r, 65000));
const b = await get(); const secs = (Date.now() - t0) / 1000;
console.log({ rows_per_sec: Math.round((b - a) / secs), rows_per_min: Math.round((b - a) / (secs / 60)), delta: b - a });
await c.end();
EOF
```

Correctness and totals:

```sql
SELECT COALESCE(sum(request_count), 0) FROM gold.daily_totals;
SELECT COALESCE(sum(request_count), 0) FROM gold.daily_requests;
SELECT COALESCE(sum(request_count), 0) FROM gold.borough_requests;
SELECT COALESCE(sum(request_count), 0) FROM gold.problem_totals;
```

## 7. Baseline summary

| Area | Measured baseline |
| --- | --- |
| Pipeline throughput | ~3,065 rows/s steady on live NYC 311 backfill |
| Single page (50k) dry-run | 11.16 s wall, 1.81 s CPU |
| API p50 / p95 / p99 | ~116–130 ms / ~540–570 ms / ~590–800 ms |
| API errors | 0 across all load runs |
| Database size after 2.9M rows | 15 MB |
| Dashboard HTML | HTTP 200 in ~0.6 s from test client |

Re-run the tests after the backfill completes and update this file with the final state.
