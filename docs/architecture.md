# Architecture and data flow

This document explains how Data Janitor works, what each part does, how data moves from the source to the
dashboard, and which limits shape the design.

## 1. Purpose

Data Janitor is a small, production-shaped data platform on free tiers. It takes the messy NYC 311 feed,
cleans every row with explicit rules, keeps useful totals for the full history, and serves a fast read-only
dashboard.

The design follows one rule: **do heavy work once in the right engine, and serve small answers from Postgres**.

- **DuckDB** (an in-process columnar SQL engine) cleans each new page.
- **Neon Postgres** stores the serving layer: full-history aggregates, a recent detail window, rejects, and logs.
- **Cloudflare Worker** sits at the edge and runs small read-only SQL through a pooled connection (Hyperdrive).
- **Cloudflare Pages** serves the static dashboard.

## 1a. Dataset-agnostic core (current design)

Every dataset is described by a manifest in `datasets/<id>.json`:

- source type (`socrata` API, `csv`, or `json`/NDJSON from a path or HTTP URL), fields, cursor field, optional
  date field;
- timezone and field rules: target name, type (`text`, `integer`, `number`, `timestamp`, `boolean`), required,
  key, date, case, placeholders, `zip5` format, regex `pattern`, `valueMap`, allowed values, numeric range,
  `notBefore` another timestamp;
- optional date: a dataset with no date field uses load time, so snapshots still get counts and charts;
- zero or more dimensions to aggregate (for example `agency`, `problem`, `borough`);
- dashboard text and which dimension fills each KPI, bar chart, and ranking table.

Supported data shape: one flat record table with a key, typed fields, optional time, and countable dimensions.
Nested or relational data, multi-sheet files, and derived columns are not part of the current manifest model.

The manifest validator in `pipeline/src/manifest.ts` rejects unsafe or incomplete configs. DuckDB SQL is
generated from the manifest, so adding a dataset needs no pipeline code. The same rules produce reject
reasons `invalid_<field>` / `missing_<field>` and repair counts keyed by target field.

The generic serving model (migration `0002_generic_datasets.sql`) is:

| Table | Purpose |
| --- | --- |
| `meta.datasets` | Registered manifests (id, title, config JSON). |
| `silver.records` | Clean recent-window rows: dataset id, record key, occurred time, JSON data. |
| `silver.rejects` | Quarantined rows with reasons, payload, and dataset id. Deduplicated per dataset. |
| `gold.daily_counts` | Counts per dataset and local day. |
| `gold.dimension_counts` | Counts per dataset, dimension, and value. |
| `meta.pipeline_runs` | Run log with `dataset_id`. Default for old rows is `nyc311`; new runs always set it. |
| `meta.ingest_state` | Cursor and watermark per dataset id. |

Generic API routes: `/api/datasets`, `/api/system` (live introspection: totals, capabilities, dataset
catalog, schemas, quality, recent runs), and `/api/overview`, `/api/daily`, `/api/dimension?name=`,
`/api/runs`, `/api/runs/latest`, all taking optional `?dataset=<id>` (default from `DEFAULT_DATASET` or
the first registered dataset).
No dataset name is hardcoded: when `?dataset` and `DEFAULT_DATASET` are absent, the API uses the first
registered dataset. NYC aliases `/api/boroughs` and `/api/top-problems` were removed. The dashboard reads the
manifest through `/api/overview` and switches labels, KPIs, bar dimension, and ranking dimension per dataset.

Rollout uses an expand/contract pattern: the old NYC tables and code stay in place until the generic tables
are loaded and the new Worker + Pages build are live. A later migration drops the legacy tables.

## 2. System context

```mermaid
flowchart TB
  subgraph Source
    NYC["NYC Open Data<br/>311 Service Requests (Socrata)"]
  end

  subgraph Data plane
    CLI["pipeline CLI<br/>Node 24 + TypeScript"]
    DUCK["DuckDB<br/>clean + validate + dedupe"]
    RAW["data/raw<br/>temporary page JSON"]
    DB[("Neon Postgres<br/>silver + gold + meta")]
  end

  subgraph Control plane
    GH["GitHub Actions<br/>daily cron + manual runs"]
    MIG["migrate runner<br/>db/migrations/*.sql"]
  end

  subgraph Serving plane
    EDGE["Cloudflare Worker<br/>Hono + pg"]
    HD["Cloudflare Hyperdrive<br/>connection pool"]
    WEB["Cloudflare Pages<br/>React dashboard"]
    USER["Reader / reviewer"]
  end

  NYC -->|"HTTPS, 50k rows per page"| CLI
  CLI -->|"page JSON"| RAW
  CLI --> DUCK
  DUCK -->|"accepted NDJSON"| CLI
  CLI -->|"COPY + upserts, one transaction per page"| DB
  DB -->|"SQL over TLS"| HD
  HD --> EDGE
  EDGE -->|"JSON + CORS"| WEB
  USER --> WEB
  GH -.->|"runs pipeline + migrate"| CLI
  MIG -->|"schema changes"| DB
```

## 3. Components

| Component | Path | What it does |
| --- | --- | --- |
| Pipeline CLI | `pipeline/src/cli.ts` | Runs the chosen mode (`--backfill`, `--incremental`, `--file`, `--dry-run`), tracks run stats, logs runs, cleans temporary files. |
| Extractor | `pipeline/src/extract.ts` | Calls the Socrata API with `$select`, `$where`, `$order`, `$limit`, `$offset`. Retries 429/5xx and network errors. Computes cursors. |
| DuckDB transform | `pipeline/src/transform.ts` | Loads one page into DuckDB and applies all cleaning rules in SQL. Produces accepted and rejected NDJSON files plus counts. |
| Loader | `pipeline/src/load.ts` | One Postgres transaction per page: stages JSON with `COPY`, upserts the recent silver window, adds counts for newly seen keys to gold, inserts rejects, and updates the ingest checkpoint. |
| Migrator | `pipeline/src/migrate.ts` | Applies `db/migrations/*.sql` in order and records them in `meta.schema_migrations`. |
| Schema | `db/migrations/0001_init.sql` | Defines `silver`, `gold`, and `meta` schemas, tables, indexes, and keys. |
| Worker API | `apps/worker/src/index.ts` | Hono app with read-only routes, CORS allowlist, cache headers, and error handling. Creates one short-lived `pg` pool per request. |
| Worker DB helper | `apps/worker/src/db.ts` | Uses the Hyperdrive binding in production; falls back to `DATABASE_URL` in local dev. |
| Worker config | `apps/worker/wrangler.toml` | Production config: `nodejs_compat`, Hyperdrive binding, `ALLOWED_ORIGIN`. |
| Worker local config | `apps/worker/wrangler.local.toml` | Local dev config without Hyperdrive, so `wrangler dev` can connect to remote Neon directly. |
| Dashboard | `apps/web/src/App.tsx` | One page: KPI cards, daily volume chart, borough chart, top problems table, latest run quality, recent runs history. |
| Dashboard API client | `apps/web/src/api.ts` | Calls `/overview`, `/daily?days=60`, `/boroughs`, `/top-problems?limit=10`, `/runs?limit=8` through TanStack Query. |
| Scheduled job | `.github/workflows/pipeline.yml` | Daily 06:17 UTC incremental run, plus manual dispatch for `incremental` or `backfill` with an optional row cap. |
| Load test | `scripts/load-test.mjs` | Sends concurrent `GET` requests to the six API read routes and prints latency percentiles. |
| Agent memory | `icm/`, `graphify-out/` | ICM stage context, lessons, and code graph for agent sessions. |

### The Worker's per-request pool

Cloudflare Workers cannot safely reuse a database socket across requests. Hyperdrive keeps the real pool near
the database. The Worker opens a small `pg` pool, runs the query, then closes it in `finally`. This fixed an
intermittent hang seen during local testing when an isolate reused a socket between requests.

## 4. Data flow

### 4.1 One page, from source to tables

```mermaid
sequenceDiagram
  participant CLI as Pipeline CLI
  participant API as Socrata API
  participant DUCK as DuckDB (in memory)
  participant PG as Neon Postgres
  participant META as meta.ingest_state

  loop each page (up to 50,000 rows)
    CLI->>API: GET rows after cursor (backfill) or since watermark (incremental)
    API-->>CLI: JSON rows
    CLI->>DUCK: read_json(page) + cleaning SQL
    DUCK-->>CLI: accepted NDJSON + rejected NDJSON + counts
    CLI->>PG: BEGIN
    CLI->>PG: COPY accepted JSON -> temp stage
    CLI->>PG: upsert recent window rows into silver.service_requests
    CLI->>PG: add gold counts for newly inserted keys only
    CLI->>PG: COPY rejected JSON -> silver.rejected_rows (deduped)
    CLI->>PG: COMMIT
    CLI->>META: save cursor / watermark after the page commits
  end
  CLI->>PG: update meta.pipeline_runs (succeeded or failed)
```

Why this order is safe:

- If the load fails, the page transaction rolls back. The cursor is not moved, so the next run fetches the
  same page again.
- If the cursor save fails after a commit, the page is fetched again. The silver upsert is idempotent, and
  gold counts are added only for keys that did not exist before (`xmax = 0` on `ON CONFLICT DO UPDATE`), so
  counts do not double.
- Rejected rows have a unique index on `(md5(payload::text), reasons)`, so a repeated fetch does not add
  duplicate rejects.

### 4.2 Backfill mode

- Source order: `:id ASC` (Socrata's row cursor).
- Filter: `:id > '<last saved id>'`.
- Page size: 50,000 (Socrata's maximum).
- State: `meta.ingest_state.backfill_row_id`, saved after every committed page.
- Completion: when a page returns fewer rows than the limit, or returns no rows.
- The run also records the maximum `created_date` seen as the watermark.
- `--limit N` stops after N rows. This is used for bounded tests.
- Incremental mode refuses to run until `backfill_done` is true. Use `--reset --backfill` to start over.

### 4.3 Incremental mode

- Window start: saved watermark minus `NYC311_LOOKBACK_DAYS` (default 3 days).
- Filter: `created_date >= '<window start>'`, ordered by `created_date, unique_key`, paged with `$offset`.
- Re-fetches the lookback window so late status or closure updates reach the silver window.
- Rows with `created_at` inside `SYNC_WINDOW_DAYS` (default 90 days) are upserted into
  `silver.service_requests`. These updates do not add gold counts.
- Only new keys add to gold counts, so repeated lookback windows do not change totals.
- The watermark moves to the maximum source `created_date` seen.

### 4.4 Cleaning rules (DuckDB SQL)

| Input problem | Rule | Result |
| --- | --- | --- |
| `unique_key` missing or not numeric | Required check | Row rejected with `invalid_unique_key` |
| `created_date` missing or not parseable | Required check | Row rejected with `invalid_created_date` |
| `complaint_type` empty or placeholder | Required check | Row rejected with `missing_complaint_type` |
| `N/A`, `Null`, `None`, `Unknown`, `Unspecified`, `-`, `#`, `Not Applicable` | Placeholder check | Value becomes `NULL` |
| Extra spaces and mixed case | Trim, collapse whitespace; uppercase for agency, problem, borough; title case for status | Normalized value |
| `created_date` / `closed_date` | Socrata local timestamps converted with `America/New_York` to `timestamptz` | Correct UTC instant |
| `closed_date` earlier than `created_date` | Repair | `closed_at = NULL`, counted in `repairs.invalidClosedAt` |
| ZIP like `11201-4321`, `112014321`, `11201` | Extract first 5 digits | Stored in `zip` |
| Invalid ZIP (non-numeric or wrong shape) | Repair | `zip = NULL`, row kept |
| Latitude outside 40.4–41.0 or longitude outside -74.3 to -73.6 | Repair | Coordinate = `NULL`, row kept |
| Unknown borough | Null it in silver | Gold uses `Unknown` |
| Duplicate `unique_key` in one page | Keep the last row | Counted in `duplicatesRemoved` |

Not stored in the serving layer: address, intersection, city, police precinct, resolution text, and narrative
fields. The 13 selected source fields are listed in `pipeline/src/types.ts`.

### 4.5 How the data is stored

```mermaid
erDiagram
  silver_service_requests {
    bigint unique_key PK
    timestamptz created_at
    timestamptz closed_at
    text agency
    text agency_name
    text problem
    text descriptor
    text status
    text borough
    text zip
    double latitude
    double longitude
    timestamptz cleaned_at
  }
  silver_rejected_rows {
    bigserial id PK
    uuid batch_id
    text unique_key
    text_array reasons
    jsonb payload
    timestamptz rejected_at
  }
  gold_daily_requests {
    date day PK
    text agency PK
    text problem PK
    int request_count
  }
  gold_daily_totals {
    date day PK
    int request_count
  }
  gold_borough_requests {
    text borough PK
    int request_count
  }
  gold_problem_totals {
    text problem PK
    int request_count
  }
  meta_pipeline_runs {
    uuid batch_id PK
    text source
    text mode
    text status
    timestamptz started_at
    timestamptz finished_at
    int rows_extracted
    int rows_accepted
    int rows_rejected
    int duplicates_removed
    text notes
  }
  meta_ingest_state {
    text source PK
    text backfill_row_id
    boolean backfill_done
    text watermark
    timestamptz updated_at
  }
```

| Table | Purpose |
| --- | --- |
| `silver.service_requests` | Last 90 days of clean detail rows. Primary key `unique_key`. Indexed on `created_at`, `problem`, `agency`. |
| `silver.rejected_rows` | Quarantine rows with reasons and the original payload. Deduplicated by payload + reasons. |
| `silver.agencies` | Distinct agency code and name. Used for the agency count. |
| `silver.problems` | Distinct normalized problem names. Used for the problem count. |
| `gold.daily_requests` | Counts by local day, agency, and problem, for the full history. |
| `gold.daily_totals` | Counts by local day. Serves KPI totals and the daily chart. |
| `gold.borough_requests` | Counts by borough. Serves the borough chart. |
| `gold.problem_totals` | Counts by problem. Serves the top-problems table. |
| `meta.pipeline_runs` | One row per CLI run: mode, status, counts, notes. |
| `meta.ingest_state` | Checkpoint for backfill and incremental runs. |
| `meta.schema_migrations` | Applied migration filenames. |

Why not store all 23.6M rows in Neon? Neon Free has 1 GB storage. Raw JSON pages alone would be far larger,
and typed full-history rows with indexes would pass 1 GB. The current split keeps full-history answers (gold
aggregates) plus recent detail rows (silver window) well inside the free limit. The raw page JSON is temporary
in `data/raw` and is deleted after each page unless `--keep-raw` is passed. Rejected payloads are kept for
quality review.

### 4.6 Serving path

```mermaid
sequenceDiagram
  participant U as Browser
  participant P as Pages (static site)
  participant W as Worker /api/overview
  participant H as Hyperdrive
  participant N as Neon Postgres

  U->>P: GET /
  P-->>U: HTML, JS, CSS
  U->>W: GET /api/overview (Origin: pages host)
  W->>W: check CORS allowlist
  W->>H: open short-lived pg pool
  H->>N: pooled TLS connection
  N-->>W: totals + latest run
  W-->>U: JSON (Cache-Control: public, max-age=60)
  W->>W: close pool in finally
```

## 5. API contract

Base URL: `https://janitor-api.adeep8961.workers.dev`

All routes are `GET`, return JSON, and send `Cache-Control: public, max-age=60`.

| Route | Query | Response |
| --- | --- | --- |
| `/api/health` | — | `{ ok, database }`; 200 when DB answers, 503 otherwise |
| `/api/overview` | — | `{ totalRequests, firstRequestAt, lastRequestAt, agencies, problems, latestRun }` |
| `/api/daily` | `days` 1–365, default 30 | `[{ day, requests }]` ordered by day |
| `/api/boroughs` | — | `[{ borough, requests }]` ordered by count |
| `/api/top-problems` | `limit` 1–50, default 10 | `[{ problem, requests }]` ordered by count |
| `/api/runs` | `limit` 1–50, default 10 | Recent run rows, newest first |
| `/api/runs/latest` | — | Latest run row, or `null` |

Environment values:

- `HYPERDRIVE` binding (production): pooled connection to Neon.
- `DATABASE_URL` (local fallback only): Neon connection string.
- `ALLOWED_ORIGIN`: comma-separated list of browser origins. Production uses the Pages origin.
- `VITE_API_URL` (build-time for the web app): API base URL, for example `https://janitor-api.adeep8961.workers.dev/api`.

## 6. Dashboard

- One route `/`, no auth, read-only.
- Header shows the latest run time and source.
- KPI cards: clean requests, date span, agencies, problem types.
- Daily volume area chart for the last 60 days.
- Borough bar chart.
- Top 10 problems table with share of total.
- Quality card: latest run status and counts, plus a recent-runs list.
- Explicit loading, empty, and error states.
- Colors and type: ink on warm paper, teal accent, monospace labels.

## 7. Production topology

```mermaid
flowchart LR
  subgraph Developer / CI
    DEV["Local CLI or GitHub Actions<br/>DATABASE_URL secret"]
  end

  subgraph Neon
    PG[("Postgres database<br/>neondb")]
  end

  subgraph Cloudflare
    HD["Hyperdrive janitor-db<br/>direct connection"]
    WK["Worker janitor-api<br/>workers.dev"]
    PGES["Pages project data-janitor<br/>pages.dev"]
  end

  DEV -->|"TLS"| PG
  WK -->|"internal socket"| HD
  HD -->|"TLS, direct Neon string"| PG
  PGES -->|"HTTPS fetch to /api/*"| WK
```

Hyperdrive uses the **direct** Neon connection string, not the `-pooler` string, because Hyperdrive does its
own pooling. The CLI and GitHub Actions use the Neon connection directly.

## 8. Security and privacy

- Public open data only. No names, phone numbers, narratives, or addresses are stored in silver.
- Secrets live in `.env`, `apps/worker/.dev.vars`, and Wrangler/GitHub secrets. All are gitignored.
- The Worker has only read routes. Query numbers are bounded (`days` 1–365, `limit` 1–50).
- CORS is an allowlist: production only allows the Pages origin. Preflight returns 204 with the allowed origin.
- Error responses return a small JSON error, not database details.
- Recommended next hardening: create a separate read-only Neon role for the Worker and keep the owner string
  only for migrations and loads. The current Hyperdrive config uses the project owner role.

## 9. Limits and scaling

| Limit | Value | Effect on this design |
| --- | --- | --- |
| Neon Free storage | 1 GB | Gold aggregates plus a 90-day silver window; no raw history in Postgres |
| Neon Free compute | 100 CU-hours/month, scale-to-zero | Small reads; first query after idle can be slower |
| Workers Free | 100k requests/day, 10 ms CPU | Worker only serializes JSON; database wait is not CPU time |
| Hyperdrive Free | 100k queries/day | About 5 queries per dashboard load |
| Pages Free | 500 builds/month | One static site |
| Socrata API | 50k rows per request | Page size fixed at 50k; optional `SODA_APP_TOKEN` raises limits |
| DuckDB Node client | `2.0.1-r.2` | Pin the version; DuckDB 2.0 is an LTS line |

When data outgrows these limits, the next steps are: a paid Neon plan for full-history detail rows, an
append-only raw archive (for example R2, which needs a paid subscription), and a queue/worker scheduler in
place of GitHub Actions. The table shapes and API contract can stay the same.

## 10. Non-goals for this version

- User accounts, login, or write endpoints.
- Continuous streaming (Kafka and similar).
- A generic upload UI for arbitrary CSV files.
- Multi-dataset support in one deployment. Swapping the dataset needs an adapter change; see
  [docs/datasets.md](docs/datasets.md).
