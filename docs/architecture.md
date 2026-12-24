# Architecture and data flow

This document explains how Data Janitor works, what each part does, how data moves from a source to the
dashboard, and which limits shape the design.

## 1. Purpose

Data Janitor is a small, production-shaped data platform on free tiers. A JSON manifest describes a flat public
dataset. One pipeline cleans every row with explicit rules, keeps full-history counts, and serves a fast
read-only dashboard.

The design follows one rule: **do heavy work once in the right engine, and serve small answers from Postgres**.

- **DuckDB** (an in-process columnar SQL engine) cleans each new page or file.
- **Neon Postgres** stores the serving layer: full-history aggregates, a recent detail window, rejects, and logs.
- **Cloudflare Worker** sits at the edge and runs small read-only SQL through a pooled connection (Hyperdrive).
- **Cloudflare Pages** serves the static dashboard.

## 1a. Manifest-driven core

Every dataset is described by a manifest in `datasets/<id>.json`:

- source type: `socrata`, `rest` (paginated JSON), `csv`, `json`/NDJSON, or `parquet`, from a local path or an
  HTTP(S) URL; fields, optional cursor field, optional date field; REST fixed params and pagination settings;
- timezone and field rules: target name, type (`text`, `integer`, `number`, `timestamp`, `boolean`), required,
  key, date, case (`upper`, `lower`, `title`), placeholder nulling, `zip5` format, regex `pattern`, `valueMap`,
  allowed values, numeric range, `notBefore` another timestamp, and `split` for multi-value text dimensions;
- optional date: a dataset with no date field uses load time, so snapshots still get counts and charts;
- zero or more dimensions to aggregate (for example `agency`, `problem`, `borough`);
- dashboard text and which dimension fills each KPI, bar chart, and ranking table. Use `bar`/`ranking` for one
  panel each, or `bars`/`rankings` arrays for several panels.

Supported data shape: one flat record table with a key, typed fields, optional time, and countable dimensions.
Nested or relational data, multi-sheet files, and derived columns are not part of the manifest model.

The manifest validator in `pipeline/src/manifest.ts` rejects unsafe or incomplete configs. DuckDB SQL is
generated from the manifest, so adding a dataset needs no pipeline code. The same rules produce reject
reasons `invalid_<field>` / `missing_<field>` and repair counts keyed by target field.

## 2. Serving model

Migrations live in `db/migrations/`:

| Table | Purpose |
| --- | --- |
| `meta.datasets` | Registered manifests (id, title, config JSON). |
| `silver.records` | Clean recent-window rows: dataset id, record key, occurred time, JSON data. |
| `silver.rejects` | Quarantined rows with reasons, payload, and dataset id. Deduplicated per dataset. |
| `gold.daily_counts` | Counts per dataset and local day. |
| `gold.dimension_counts` | Counts per dataset, dimension, and value. Multi-value dimensions add one count per token. |
| `meta.pipeline_runs` | Run log with `dataset_id`. |
| `meta.ingest_state` | Cursor, backfill flag, and watermark per dataset id. |
| `meta.schema_migrations` | Applied migration filenames. |

Migration `0002_generic_datasets.sql` added the generic tables. Migration `0003_drop_legacy.sql` dropped the old
NYC-specific tables from the first proof (`silver.service_requests`, `silver.rejected_rows`, `silver.agencies`,
`silver.problems`, `gold.daily_requests`, `gold.daily_totals`, `gold.borough_requests`, `gold.problem_totals`).
Only the generic tables remain.

## 3. System context

```mermaid
flowchart TB
  subgraph Sources
    SRC["Socrata API / REST API / CSV / JSON / Parquet<br/>one manifest per dataset"]
  end

  subgraph Data plane
    CLI["pipeline CLI<br/>Node 24 + TypeScript"]
    DUCK["DuckDB<br/>clean + validate + dedupe"]
    RAW["data/raw<br/>temporary source files"]
    DB[("Neon Postgres<br/>silver + gold + meta")]
  end

  subgraph Control plane
    GH["GitHub Actions<br/>daily cron, manual runs, health check"]
    MIG["migrate runner<br/>db/migrations/*.sql"]
  end

  subgraph Serving plane
    EDGE["Cloudflare Worker<br/>Hono + pg"]
    HD["Cloudflare Hyperdrive<br/>connection pool"]
    WEB["Cloudflare Pages<br/>React dashboard"]
    USER["Reader / reviewer"]
  end

  SRC -->|"pages, files, or rows"| CLI
  CLI -->|"temporary files"| RAW
  CLI --> DUCK
  DUCK -->|"accepted NDJSON"| CLI
  CLI -->|"COPY + upserts + checkpoint, one transaction per page"| DB
  DB -->|"SQL over TLS (read-only role)"| HD
  HD --> EDGE
  EDGE -->|"JSON + CORS"| WEB
  USER --> WEB
  GH -.->|"runs pipeline + migrate + health check"| CLI
  MIG -->|"schema changes"| DB
```

## 4. Components

| Component | Path | What it does |
| --- | --- | --- |
| Pipeline CLI | `pipeline/src/cli.ts` | Runs `--backfill`, `--incremental`, `--file`, or `--dry-run`; tracks run stats; logs runs; cleans temporary files. |
| Manifest loader | `pipeline/src/manifest.ts` | Loads and validates manifests, sources, rules, split fields, and dashboard panels. |
| Validator | `pipeline/src/validate.ts` | `pnpm validate`: checks every manifest in `datasets/`. |
| Extractor | `pipeline/src/extract.ts` | Socrata SODA queries with `$select/$where/$order/$limit/$offset`; REST page/offset pagination with dot-path rows; retries 429/5xx and network errors. |
| DuckDB transform | `pipeline/src/transform.ts` | Loads a page or file (JSON, NDJSON, CSV, Parquet) and applies all cleaning rules in SQL; optional `since` filter for dated incremental file loads. Produces accepted and rejected NDJSON plus counts and max date. |
| Loader | `pipeline/src/load.ts` | One Postgres transaction per page: stage JSON with `COPY`, upsert the recent silver window, add counts for newly seen keys or tokens to gold, insert rejects, and save the checkpoint atomically. |
| Migrator | `pipeline/src/migrate.ts` | Applies `db/migrations/*.sql` in order and records them in `meta.schema_migrations`. |
| Worker API | `apps/worker/src/index.ts` | Hono app with read-only routes, CORS allowlist, cache headers, and error handling. Creates one short-lived `pg` pool per request. |
| Worker DB helper | `apps/worker/src/db.ts` | Uses the Hyperdrive binding in production; falls back to `DATABASE_URL` in local dev. |
| Dashboard | `apps/web/src/App.tsx` | Dataset overview (KPIs, daily chart, one or more bar charts and rankings, run quality) and System map (architecture, catalog, progress, schemas, rules, capabilities, recent runs). |
| Dashboard API client | `apps/web/src/api.ts` | Calls `/datasets`, `/overview`, `/daily`, `/dimension`, `/runs`, `/system` through TanStack Query. |
| Scheduled jobs | `.github/workflows/pipeline.yml` | Daily 06:17 UTC incremental run, plus manual dispatch for `incremental` or `backfill` with `dataset` and optional row cap. |
| Health alert | `.github/workflows/health-check.yml`, `scripts/check-health.mjs` | Every 6 hours, checks `/api/health`. Opens or comments on a GitHub issue when the API is down, stale, or has failed runs in 24 hours. |
| Load test | `scripts/load-test.mjs` | Sends concurrent `GET` requests to the six read routes and prints latency percentiles. |
| Agent memory | `icm/`, `graphify-out/` | ICM stage context, lessons, and code graph for agent sessions. |

### The Worker's per-request pool

Cloudflare Workers cannot safely reuse a database socket across requests. Hyperdrive keeps the real pool near
the database. The Worker opens a small `pg` pool, runs the query, then closes it in `finally`. This fixed an
intermittent hang seen during local testing when an isolate reused a socket between requests.

## 5. Data flow

### 5.1 One page, from source to tables

```mermaid
sequenceDiagram
  participant CLI as Pipeline CLI
  participant SRC as Source API or file
  participant DUCK as DuckDB (in memory)
  participant PG as Neon Postgres

  loop each page or file (up to 50,000 rows)
    CLI->>SRC: fetch rows (page, offset, or file)
    SRC-->>CLI: rows
    CLI->>DUCK: read rows + cleaning SQL (optional since filter)
    DUCK-->>CLI: accepted NDJSON + rejected NDJSON + counts + max date
    CLI->>PG: BEGIN
    CLI->>PG: COPY accepted JSON -> temp stage
    CLI->>PG: upsert recent window rows into silver.records
    CLI->>PG: add gold counts for newly inserted keys or split tokens
    CLI->>PG: COPY rejected JSON -> silver.rejects (deduped)
    CLI->>PG: save cursor / watermark in meta.ingest_state
    CLI->>PG: COMMIT
  end
  CLI->>PG: update meta.pipeline_runs (succeeded or failed)
```

Why this order is safe:

- If the load fails, the page transaction rolls back. Counts, rejects, and the checkpoint all roll back
  together, so the next run fetches the same page again.
- The checkpoint is saved inside the same transaction as the counts. A committed page never needs a re-fetch,
  so a page older than the 90-day silver window cannot add its counts twice.
- The silver upsert is idempotent for repeated recent pages.
- Rejected rows have a unique index on `(dataset_id, md5(payload::text), reasons)`, so a repeated fetch does not
  add duplicate rejects.

### 5.2 Source modes

- **Socrata backfill:** order by `:id ASC`, filter `:id > '<last saved id>'`, page size up to 50,000. The cursor
  and the counts commit together. Completion is saved when a page returns fewer rows than the limit.
- **Socrata incremental:** `created_date >= '<watermark - lookback days>'`, ordered by date and key, paged by
  offset. New keys add gold counts; recent rows upsert into silver. Requires `backfill_done = true`.
- **REST backfill:** pages through `page` or `offset` parameters, optional fixed `params` and `rowsPath`. The
  next page index is saved with the page transaction, so the walk is resumable.
- **REST incremental:** walks the pages and keeps rows at or after `watermark - lookback days` by the date
  field.
- **CSV / JSON / NDJSON / Parquet:** one file from a local path or HTTP(S) URL. `--backfill` loads the whole
  file. `--incremental` filters rows by the date field at or after `watermark - lookback days`.
- **Snapshot (no date field):** uses load time as the record time. Incremental mode is refused.

### 5.3 Cleaning rules (DuckDB SQL)

| Input problem | Rule | Result |
| --- | --- | --- |
| Key or date missing or unparseable | Required check | Row rejected with `invalid_<field>` |
| Required field empty or placeholder | Required check | Row rejected with `missing_<field>` |
| `N/A`, `Null`, `None`, `Unknown`, `Unspecified`, `-`, `#`, `Not Applicable` | Placeholder check | Value becomes `NULL` |
| Extra spaces and mixed case | Trim, collapse whitespace; optional `case` | Normalized value |
| Constraints: `zip5`, regex `pattern`, `valueMap`, `allowed`, `min`/`max`, `notBefore` | Repair | Value becomes `NULL` (or mapped), counted in `repairs` |
| Duplicate key in one page | Keep the last row | Counted in `duplicatesRemoved` |
| `split` on a text dimension | Count each trimmed token once per row | Multiple dimension counts per row |

The NYC 311 rules in `datasets/nyc311.json` apply these generically: uppercase agency, problem, and borough;
title-case status; ZIP to 5 digits; NYC coordinate bounds; `closed_date` not before `created_date`; allowed
borough list. Chicago 311 in `datasets/chicago311.json` uses different fields, bounds, and timezone with no
code changes.

### 5.4 Storage size

Why not store all 23.6M rows in Neon? Neon Free has 1 GB storage. Gold aggregates plus a 90-day silver window
stay well below the limit. Raw files live temporarily in `data/raw` and are deleted after each page unless
`--keep-raw` is passed. Rejected payloads are kept for quality review and pruned after 90 days.

### 5.5 Serving path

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
  H->>N: pooled TLS connection as janitor_ro
  N-->>W: totals + latest run
  W-->>U: JSON (Cache-Control: public, max-age=60)
  W->>W: close pool in finally
```

## 6. API contract

Base URL: `https://janitor-api.adeep8961.workers.dev`

All routes are `GET` and return JSON. Data routes send `Cache-Control: public, max-age=60`.

| Route | Query | Response |
| --- | --- | --- |
| `/api/health` | — | `{ ok, database, latestRunAt, failedRuns24h, runningRuns, stale }`; 200 when the DB answers, 503 otherwise |
| `/api/datasets` | — | Registered datasets with `isDefault` |
| `/api/system` | — | Live totals, capabilities, dataset catalog, progress, schemas, reject reasons, recent runs |
| `/api/overview` | `dataset` optional | Totals, date span, manifest-driven dashboard config, dimensions, latest run |
| `/api/daily` | `dataset`, `days` 1–365, default 30 | `[{ day, requests }]` for the last N recorded days |
| `/api/dimension` | `dataset`, `name`, `limit` 1–100, default 10 | `[{ value, requests }]` ordered by count |
| `/api/runs` | `dataset`, `limit` 1–50, default 10 | Recent run rows, newest first |
| `/api/runs/latest` | `dataset` | Latest run row, or `null` |

Dataset resolution: `?dataset=<id>`, else `DEFAULT_DATASET`, else the first registered dataset. An unknown id
returns 404 `dataset_not_found`. An unknown dimension returns 400 `unknown_dimension`.

Environment values:

- `HYPERDRIVE` binding (production): pooled connection to Neon through role `janitor_ro`.
- `DATABASE_URL` (local fallback only): connection string.
- `ALLOWED_ORIGIN`: comma-separated browser origins. Production uses the Pages origin.
- `DEFAULT_DATASET`: default dataset id.
- `VITE_API_URL` (build-time for the web app): API base URL.

## 7. Dashboard

- One route `/`, no auth, read-only.
- Dataset picker; default dataset comes from `/api/datasets`.
- KPI cards from the manifest: clean records, date span, manifest KPI dimensions.
- Daily volume area chart for the last 60 recorded days.
- One or more bar charts (`bars` plus legacy `bar`) and ranking tables (`rankings` plus legacy `ranking`).
- Quality card: latest run status and counts, plus a recent-runs list.
- System map: architecture flow, live dataset cards with backfill progress, field schemas, cleaning rules,
  capabilities, reject reasons, and cross-dataset recent runs.
- Explicit loading, empty, and error states.
- Colors and type: ink on warm paper, teal accent, monospace labels.

## 8. Production topology

```mermaid
flowchart LR
  subgraph Developer / CI
    DEV["Local CLI or GitHub Actions<br/>owner DATABASE_URL secret"]
  end

  subgraph Neon
    PG[("Postgres database<br/>neondb")]
  end

  subgraph Cloudflare
    HD["Hyperdrive janitor-db<br/>direct, read-only role"]
    WK["Worker janitor-api<br/>workers.dev"]
    PGES["Pages project data-janitor<br/>pages.dev"]
  end

  DEV -->|"TLS"| PG
  WK -->|"internal socket"| HD
  HD -->|"TLS, direct Neon string as janitor_ro"| PG
  PGES -->|"HTTPS fetch to /api/*"| WK
```

Hyperdrive uses the **direct** Neon connection string, not the `-pooler` string, because Hyperdrive does its
own pooling. Migrations and loads use the owner `DATABASE_URL`.

## 9. Security and privacy

- Public open data only. Only manifest-selected fields are stored; addresses and narratives stay out.
- Secrets live in `.env`, `apps/worker/.dev.vars`, and Wrangler/GitHub secrets. All are gitignored.
- The Worker has only read routes. Query numbers are bounded (`days` 1–365, `limit` 1–50 or 1–100).
- The Worker connects through Hyperdrive with Neon role `janitor_ro` (SELECT only on `silver`, `gold`, `meta`).
- CORS is an allowlist: production only allows the Pages origin. Preflight returns 204 with the allowed origin.
- Error responses return a small JSON error, not database details.

## 10. Limits and scaling

| Limit | Value | Effect on this design |
| --- | --- | --- |
| Neon Free storage | 1 GB | Gold aggregates plus a 90-day silver window |
| Neon Free compute | 100 CU-hours/month, scale-to-zero | Small reads; first query after idle can be slower |
| Workers Free | 100k requests/day, 10 ms CPU | Worker only serializes JSON; database wait is not CPU time |
| Hyperdrive Free | 100k queries/day | About 5 queries per dashboard load |
| Pages Free | 500 builds/month | One static site |
| Socrata API | 50k rows per request | Page size capped at 50k; optional token raises limits |
| DuckDB Node client | `2.0.1-r.2` | Pin the version; DuckDB 2.0 is an LTS line |

When data outgrows these limits, the next steps are a paid Neon plan for full-history detail rows, an
append-only raw archive (for example R2), and a queue/worker scheduler in place of GitHub Actions. The table
shapes and API contract can stay the same.

## 11. Non-goals for this version

- User accounts, login, or write endpoints.
- Continuous streaming (Kafka and similar).
- A generic upload UI for arbitrary files.
- Multi-sheet files, nested/relational data, and derived columns.
- Custom domain and Cloudflare zone cache rules: the Cloudflare account has no zone. The Worker already sends
  `Cache-Control: public, max-age=60`; add a custom domain first if edge caching is needed.
