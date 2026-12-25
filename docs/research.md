# Research: design, approaches, options and stack

Checked December 2026. Sources are linked inline. This document records the decisions that shaped the final
system and the evidence behind them.

## 1. What "production-grade" means here

| Property | What it means in this project | How the system does it |
| --- | --- | --- |
| Layered data | Raw stays raw; clean rows are typed; dashboard answers are pre-aggregated | Raw page JSON in `data/raw` (temporary); `silver` clean rows; `gold` aggregates |
| Quality gates | Bad rows never silently reach the dashboard | Required-field rejects with reasons in `silver.rejects`; risky fields repaired to `NULL` and counted |
| Idempotency | Re-running does not change counts | Per-page upserts; gold adds counts only for newly inserted keys; rejects deduplicated |
| Resumability | A stopped run continues safely | Cursor and watermark saved in `meta.ingest_state` in the same transaction as each committed page |
| Observability | You can see what each run did | `meta.pipeline_runs` (status, counts, notes); page progress logs; API health route |
| Versioned schema | Schema changes are reviewed files | SQL migrations in `db/migrations/`, applied by a runner with `meta.schema_migrations` |
| Small secret surface | No secrets in git; read-only public API | `.env` and `.dev.vars` ignored; Worker has only GET routes; CORS allowlist; bounded query values |

This follows the medallion pattern (raw → clean → serving) described by Databricks
([medallion architecture](https://docs.databricks.com/aws/en/lakehouse/medallion)) and keeps rejected rows
for review, a common "warn vs drop vs fail" production practice
([Databricks production readiness](https://docs.databricks.com/aws/en/ldp/best-practices/production-readiness)).

## 2. Design approaches considered

| Approach | How it works | Strengths | Weaknesses here | Decision |
| --- | --- | --- | --- | --- |
| A. Batch snapshot reload | Fetch a slice, truncate and reload one transaction | Simple, idempotent | Does not scale to 23.6M rows; re-does all work each run | Rejected |
| B. Incremental batch ELT with DuckDB + scheduled runs | Page through all history once, then daily incremental upserts; DuckDB cleans, Neon serves | Scales to full dataset, resumable, free, easy to test | Data freshness equals last run; needs a scheduler | **Chosen** |
| C. Edge pipeline (Cron Worker + Queues + R2) | Everything runs on Cloudflare | No laptop or CI needed | More parts; free Worker CPU is 10 ms; R2 needs a payment method; heavy transforms are awkward | Later option |
| D. dbt-style warehouse transforms | Load raw, then dbt models and tests in Postgres | Declarative SQL, tests, docs | Extra toolchain; Neon Free runs the database, heavy transforms still better in DuckDB | Borrow ideas only |
| E. Streaming (Kafka, ClickHouse, Snowflake) | Continuous ingest and warehouse compute | Very high throughput | Cost and setup break the no-card constraint | Not for this project |

Cloudflare facts behind option C: Workers Free gives 100k requests/day, 10 ms CPU per request, and 128 MB
memory ([Workers limits](https://developers.cloudflare.com/workers/platform/limits)). Time waiting on a
database does not count as CPU time. R2 has a free tier, but R2 is a separate paid subscription that needs a
payment method on file ([R2 pricing](https://developers.cloudflare.com/r2/pricing)). Hyperdrive is included in
all Workers plans and has a daily free query allowance ([Cloudflare plans](https://www.cloudflare.com/plans/)).

## 3. Why the serving layer is split

Neon Free has 1 GB storage. Full NYC 311 history is 23.6M rows; raw JSON pages alone would be many gigabytes,
and typed rows with indexes would exceed 1 GB.

The design therefore separates concerns:

- **DuckDB** cleans each page and computes aggregates. It runs in process and does not need a server.
- **Neon gold tables** keep full-history answers: daily totals, day × agency × problem counts, borough totals,
  and problem totals. They stay small (measured 15 MB database at 2.9M loaded rows).
- **Neon silver window** keeps the last 90 days of clean detail rows for recent lookups and update handling.
- **Rejected rows** keep their payload and reasons for quality review.
- **Raw page JSON** is temporary unless `--keep-raw` is set.

If the project later needs full-history detail rows in Postgres, move to a paid Neon plan or add a raw archive
on R2 (paid subscription). The API shapes do not need to change.

## 4. Language and engine decision (data-driven)

The workload is: fetch a page over HTTPS, clean 50,000 rows with SQL, write results to a remote Postgres.
The language only orchestrates APIs and SQL. The heavy work runs in DuckDB (C++).

### Measurements from this project

| Test | Result |
| --- | --- |
| 50k-row live dry-run (fetch + DuckDB clean) | 11.16 s wall, 1.81 s CPU total (1.47 s user + 0.34 s sys) |
| First 50k-row backfill page (fetch + clean + Neon load) | 43.73 s wall, 4.44 s CPU |
| Steady state on the real 23.6M-row backfill | **~3,065 rows/second**, ~184k rows/minute |
| Public API read load, concurrency 24 | p50 116 ms, p95 559 ms, p99 797 ms, 0 errors |

Most time is network wait and remote database work, not JavaScript CPU. A faster language for the orchestration
layer would not change the result much.

| Option | Performance for this job | Long-term maintenance | Verdict |
| --- | --- | --- | --- |
| **TypeScript + DuckDB SQL** | DuckDB native speed; orchestration overhead small (measured above) | One language for pipeline, Worker, and React app. Workers is TypeScript-first. One pnpm toolchain, shared config, one test runner. [`@duckdb/node-api`](https://www.npmjs.com/package/@duckdb/node-api) works on Node 24. | **Chosen** |
| Python (uv) pipeline + TS Worker/web | Similar, since DuckDB still does the work | Best data ecosystem (pandas, Polars, dbt). Adds a second language and toolchain; local system Python is 3.9 (end of life), so uv/pyenv is needed. Python Workers are GA but run on Pyodide (WebAssembly), with no threads and special builds for native packages ([Cloudflare](https://blog.cloudflare.com/python-workers-ga)). | Good alternative, not chosen |
| Go pipeline + TS Worker/web | No measured gain: job is I/O and DuckDB bound | DuckDB Go bindings use cgo and need a C compiler; cross-compiling needs extra toolchains ([DuckDB Go](https://www.duckdb.org/docs/current/clients/go/overview)); v2 had recent breaking changes. Workers does not run Go directly, only WebAssembly ([Cloudflare languages](https://developers.cloudflare.com/workers/languages)). | Rejected |
| Rust | Highest raw speed for custom CPU code | Highest build and maintenance cost, DuckDB linking complexity, second language | Rejected |

Risk to manage: the DuckDB Node client is `2.0.1-r.2` (a release candidate). DuckDB 2.0 is an LTS line
supported to at least October 2027 ([DuckDB 2.0 announcement](https://www.duckdb.org/2026/10/21/announcing-duckdb-200)).
Pin the version and upgrade with tests.

## 5. Industry stack vs this project

| Layer | Common industry choices | This project |
| --- | --- | --- |
| Ingestion | Fivetran, Airbyte, `dlt`, custom scripts | TypeScript CLI calling the Socrata API, retries, cursor |
| Orchestration | Airflow, Dagster, Prefect, cron | GitHub Actions schedule + manual dispatch; local CLI |
| Transform | dbt, SQLMesh, Spark, DuckDB | DuckDB SQL per page, tested |
| Warehouse | Snowflake, BigQuery, Databricks, Postgres, ClickHouse | Neon Postgres for serving; DuckDB as batch engine |
| Quality | Great Expectations, Soda, dbt tests, pandera | SQL rules in transform, rejects table, totals checks, load test |
| Serving | Metabase, Looker, custom web app | Cloudflare Worker API + Cloudflare Pages dashboard |
| Edge/DB access | Serverless HTTP driver, Hyperdrive/pooler | Worker + `pg` + Hyperdrive (direct Neon string) |

## 6. Hyperdrive and database access decisions

- **Hyperdrive from day one.** Production uses the `HYPERDRIVE` binding. Hyperdrive pools connections near the
  database. The config uses the **direct** Neon connection string because Hyperdrive does its own pooling. The
  Neon guide says the same: turn connection pooling off for Hyperdrive
  ([Neon + Hyperdrive](https://neon.com/docs/guides/cloudflare-hyperdrive)).
- **One pool per request.** Workers must not reuse database sockets across requests. An early local test hung
  intermittently when a pool was cached in the isolate; creating a short-lived pool per request fixed it.
- **Local dev uses `DATABASE_URL`.** Wrangler's local Hyperdrive emulation only accepts a local Postgres URL,
  so `apps/worker/wrangler.local.toml` omits the Hyperdrive binding for local dev.
- **Worker API version.** Replaced the earlier Neon HTTP driver with `pg` + Hyperdrive for lower latency and
  the production path.

## 7. Free-tier budget (December 2026)

| Service | Free allowance | Actual use |
| --- | --- | --- |
| Neon Free | 1 GB storage, 100 CU-hours/month, 5 GB egress, no card | 15 MB after 2.9M rows loaded |
| Cloudflare Workers Free | 100k requests/day, 10 ms CPU | Load tests used under 1k requests total; dashboard uses ~5 queries per load |
| Cloudflare Hyperdrive | Included, 100k queries/day | One query per API request |
| Cloudflare Pages Free | 500 builds/month, 20k files | One static site |
| Cloudflare R2 | Free tier exists, needs payment method | Not used |
| Socrata API | Public, no key needed | 50k rows per request; `SODA_APP_TOKEN` optional |

## 8. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Socrata throttles or changes fields | Retries with backoff, explicit column map, optional `SODA_APP_TOKEN`, sample fixture for offline tests |
| Neon Free storage grows with the silver window | 90-day window default (`SYNC_WINDOW_DAYS`), aggregates only for full history, database size checked during load |
| Free compute quota | Pre-aggregated gold tables; one small query per panel; scale-to-zero |
| Worker CPU limit | Worker only parses bounded query params and serializes small JSON |
| Duplicate counts on re-fetch | Gold counts added only for inserted keys (`xmax = 0`); the checkpoint saves in the page transaction; rejects and silver upserts are idempotent |
| Run interruption | Cursor saved per page; page transaction rolls back counts, rejects, and checkpoint on failure |
| Worker DB role | Dedicated read-only Neon role `janitor_ro` through Hyperdrive for SELECT only |
| Accuracy of "cleaned" data | Explicit rules and tests; rejected payloads kept; totals cross-checked |
| Agent or human misuse | `--dry-run`, `--limit`, explicit `--reset`, approval gates, secrets kept out of git |

## 9. References

- Databricks medallion architecture: https://docs.databricks.com/aws/en/lakehouse/medallion
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits
- Cloudflare Workers languages: https://developers.cloudflare.com/workers/languages
- Cloudflare Python Workers GA: https://blog.cloudflare.com/python-workers-ga
- Cloudflare Hyperdrive + Neon: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/neon
- Neon + Hyperdrive guide: https://neon.com/docs/guides/cloudflare-hyperdrive
- Neon plans: https://neon.com/docs/introduction/plans
- DuckDB 2.0 LTS announcement: https://www.duckdb.org/2026/10/21/announcing-duckdb-200
- DuckDB Go client: https://www.duckdb.org/docs/current/clients/go/overview
- NYC Open Data 311 dataset: https://data.cityofnewyork.us/Social-Services/311-Service-Requests-from-2020-to-Present/erm2-nwe9
