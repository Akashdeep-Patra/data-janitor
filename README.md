<div align="center">

<img src="docs/brand/banner.svg" width="100%" alt="Data Janitor — turn any messy dataset into clean data and a trustworthy dashboard" />

**Turn any messy dataset into clean data and a trustworthy dashboard.**

A manifest-driven data pipeline, a small Neon Postgres store, an edge API, and a live dashboard.
No dataset is hardcoded. Describe a source in JSON and the same system cleans it, stores it, and serves it.

<br/>

<a href="https://data-janitor-6bu.pages.dev"><img alt="Live dashboard" src="https://img.shields.io/badge/DASHBOARD-LIVE-0f6f68?style=for-the-badge&labelColor=0a4f4a" /></a>
<a href="https://janitor-api.adeep8961.workers.dev/api/health"><img alt="API health" src="https://img.shields.io/badge/API-HEALTH-0f6f68?style=for-the-badge&labelColor=0a4f4a" /></a>
<a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/LICENSE-MIT-c96a2b?style=for-the-badge&labelColor=5a2d10" /></a>
<a href="https://github.com/Akashdeep-Patra/data-janitor/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/Akashdeep-Patra/data-janitor/ci.yml?branch=main&style=for-the-badge&label=CHECKS" /></a>

<br/>

<img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white" />
<img alt="DuckDB" src="https://img.shields.io/badge/DuckDB-cleaning-fff000?style=flat-square&logo=duckdb&logoColor=black" />
<img alt="Neon Postgres" src="https://img.shields.io/badge/Neon-Postgres-00e599?style=flat-square&logo=postgresql&logoColor=black" />
<img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Worker%20%2B%20Pages-f38020?style=flat-square&logo=cloudflare&logoColor=white" />

</div>

<img src="docs/screenshots/dashboard-overview.png" alt="Data Janitor dashboard: dataset overview with totals, daily chart, bar chart, ranking, and run quality" width="100%" />

---

## What is Data Janitor?

Public datasets are big, inconsistent, and hard to trust. Data Janitor takes one flat record dataset and gives you:

- **Clean rows.** A pipeline validates types, removes duplicates, repairs risky fields, and rejects bad rows with reasons.
- **A small, fast store.** Full-history counts stay in aggregate tables. Only the recent 90 days of detail rows are kept.
- **A live API and dashboard.** One Cloudflare Worker reads Neon. One React dashboard shows the data and the system itself.
- **Any dataset.** Add a JSON manifest. The pipeline, schema, API, and dashboard all read it. No dataset names live in code.

The live demo uses **NYC 311 Service Requests** (about 23.6 million rows) and **Chicago 311 Service Requests**
(a second real dataset with different fields, bounds, timezone, and multi-panel dashboard), plus two tiny
example datasets to show CSV and no-date sources. Swap in your own dataset by adding one manifest file.

| Use it now | Link |
| --- | --- |
| Live dashboard | [data-janitor-6bu.pages.dev](https://data-janitor-6bu.pages.dev) |
| API health | [janitor-api.adeep8961.workers.dev/api/health](https://janitor-api.adeep8961.workers.dev/api/health) |
| System introspection | [janitor-api.adeep8961.workers.dev/api/system](https://janitor-api.adeep8961.workers.dev/api/system) |
| Source code | [github.com/Akashdeep-Patra/data-janitor](https://github.com/Akashdeep-Patra/data-janitor) |

---

## Try it in 30 seconds

Open the **[live dashboard](https://data-janitor-6bu.pages.dev)**. No account. No install. It is public and read-only.

1. Use the dataset picker to switch between **NYC 311**, **Chicago 311**, **Community events**, and
   **Inventory snapshot**.
2. Look at the **Dataset overview**: clean rows, rejects, daily chart, bar charts, top rankings, and run quality.
3. Open **System map**: see the architecture flow, every dataset card, backfill progress, field schemas, cleaning
   rules, reject reasons, capabilities, and runs across all datasets.

<img src="docs/screenshots/system-map.png" alt="System map: architecture flow, live dataset cards, schemas, capabilities, and recent runs" width="100%" />

---

## Look what it can do

| | | | |
| :--- | :--- | :--- | :--- |
| **One manifest per dataset.** Source, fields, rules, dimensions, and dashboard text in JSON. | **Socrata, REST, CSV, JSON/NDJSON and Parquet.** Local file or HTTP URL. Snapshots with no date column work. | **Visible data quality.** Rejects have reasons. Repairs are counted. Every run is logged. | **Resumable backfill.** Save the cursor in the same transaction as the page. Stop and continue without losing a row. |
| **Any dataset.** Switch datasets from one picker. Labels and charts change to match. | **System map.** The dashboard shows the live system: totals, progress, schemas, rules, and runs. | **Edge API.** Cloudflare Worker + Hyperdrive + Neon read-only role, with a strict CORS allowlist. | **Free-tier friendly.** 23.6M rows go through DuckDB. Neon stores only what the dashboard needs. |

**Cleaning rules you can declare**

- Required fields, type checks, and date parsing
- Placeholder and empty-value repair
- Case folding, regex patterns, and value maps
- ZIP and coordinate checks, numeric bounds
- Duplicate detection on a key field (keeps the latest row)
- Multi-dimension counts from a single field
- Multi-value dimensions: split one text field on a separator and count each token
- One or more bar charts and ranking tables from the manifest

**Sources you can declare**

- `socrata` — paginated SODA API with resumable backfill and incremental sync
- `rest` — paginated JSON API (page or offset), fixed params, dot-path rows, dated incremental sync
- `csv` — local path or HTTP URL
- `json` / `ndjson` — local path or HTTP URL
- `parquet` — local path or HTTP URL, read by DuckDB

Dated CSV, JSON, and Parquet sources support `--incremental` with a date filter.

---

## Bring your own dataset

Add `datasets/my-data.json`:

```json
{
  "schemaVersion": 1,
  "id": "my-data",
  "title": "My public dataset",
  "description": "A short line about what this data shows.",
  "sourceUrl": "data/samples/events.csv",
  "source": {
    "type": "csv",
    "path": "data/samples/events.csv",
    "fields": ["event_id", "event_date", "category", "venue", "tickets"]
  },
  "timezone": "UTC",
  "fields": [
    { "source": "event_id", "target": "id", "type": "integer", "required": true, "key": true },
    { "source": "event_date", "target": "event_at", "type": "timestamp", "required": true, "date": true },
    { "source": "category", "target": "category", "type": "text", "required": true, "case": "upper", "split": ";" },
    { "source": "venue", "target": "venue", "type": "text", "case": "title" },
    { "source": "tickets", "target": "attendees", "type": "integer", "min": 0 }
  ],
  "dimensions": ["category", "venue"],
  "dashboard": {
    "headline": "My dataset, cleaned.",
    "lede": "A short line about what this data shows.",
    "sourceNote": "Source: local CSV sample",
    "kpis": [{ "dimension": "venue", "label": "Venues", "hint": "Distinct venues" }],
    "bars": [{ "dimension": "category", "label": "Category", "title": "Events by category" }],
    "rankings": [{ "dimension": "venue", "label": "Ranking", "title": "Top venues", "itemLabel": "Venue", "limit": 10 }]
  }
}
```

Then validate and load:

```bash
npx --yes pnpm@10 validate
npx --yes pnpm@10 pipeline -- --dataset my-data --file data/samples/events.csv --dry-run
npx --yes pnpm@10 pipeline -- --dataset my-data --backfill
```

The dataset appears in the picker and the System map. No code changes are needed.

---

## Run it locally

You need Node 24, pnpm 10, and (for loading data) a Postgres database such as [Neon](https://neon.tech).

```bash
git clone https://github.com/Akashdeep-Patra/data-janitor.git
cd data-janitor
npx --yes pnpm@10 install

# Checks (unit tests need no database; database tests skip without TEST_DATABASE_URL)
npx --yes pnpm@10 validate
npx --yes pnpm@10 typecheck
npx --yes pnpm@10 test
npx --yes pnpm@10 build

# Database + Worker route tests against a test database (CI uses a Postgres service)
TEST_DATABASE_URL="postgresql://..." npx --yes pnpm@10 test

# Dry-run on sample files (no database needed)
npx --yes pnpm@10 pipeline -- --dataset nyc311 --file data/samples/nyc311-sample.json --dry-run
npx --yes pnpm@10 pipeline -- --dataset example-events --file data/samples/events.csv --dry-run
npx --yes pnpm@10 pipeline -- --dataset example-inventory --file data/samples/inventory.csv --dry-run
```

Load into Postgres and run the apps:

```bash
cp .env.example .env                         # set DATABASE_URL
npx --yes pnpm@10 migrate                    # create silver, gold, and meta tables
npx --yes pnpm@10 pipeline -- --dataset example-events --backfill

cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # set DATABASE_URL
npx --yes pnpm@10 dev:worker                 # http://127.0.0.1:8787
npx --yes pnpm@10 dev:web                    # http://127.0.0.1:5173
```

Load the live NYC dataset (takes about 2 hours; safe to stop and resume):

```bash
npx --yes pnpm@10 pipeline -- --dataset nyc311 --backfill
npx --yes pnpm@10 pipeline -- --dataset nyc311 --incremental   # daily update after backfill
```

---

## Put it on your own free cloud account

You need a Neon project, a Cloudflare account, and a Hyperdrive config.

```bash
# 1. Create the database schema
npx --yes pnpm@10 migrate

# 2. Create a Hyperdrive config that points at Neon, then set its id in apps/worker/wrangler.toml
npx --yes wrangler hyperdrive create janitor-db --connection-string="postgres://..."

# 3. Deploy the API
cd apps/worker && npx --yes wrangler deploy

# 4. Build and deploy the dashboard
cd ../web && VITE_API_URL="https://<your-worker>.workers.dev/api" VITE_DATASET=nyc311 \
  npx --yes pnpm@10 --filter @janitor/web build
npx --yes wrangler pages deploy dist --project-name <your-pages-project> --branch main
```

Set `ALLOWED_ORIGIN` in `apps/worker/wrangler.toml` to your Pages URL. Full steps, secrets, and rollback are in
[docs/operations.md](docs/operations.md). Use a read-only Neon role for the Worker connection.

---

## Good to know

- **Read-only public demo.** No login and no writes. Only public open data is stored. Address, city, precinct,
  and narrative fields are dropped.
- **Two real datasets are live.** NYC 311 has a full-history backfill. Chicago 311 has a verified manifest and a
  bounded live load; run `--dataset chicago311 --backfill` to fill its history.
- **Small examples are fixtures.** `example-events` and `example-inventory` prove other dataset shapes work.
- **Open source.** MIT license. Fork it, add a manifest, ship it.

---

## Under the hood

<details>
<summary><b>Tech stack, architecture, and project layout</b> (click to open)</summary>

<br/>

**Stack:** TypeScript · Node · DuckDB · Neon Postgres · Cloudflare Workers + Hyperdrive · React 19 · Vite · TanStack Query · Recharts

**How a request flows**

```text
Browser
  → Cloudflare Pages (static React dashboard)
  → GET /api/... on Cloudflare Worker (Hono + pg)
  → Hyperdrive (connection pool)
  → Neon Postgres (silver, gold, meta schemas)
```

**How a row flows**

```text
Manifest (datasets/<id>.json)
  → Pipeline CLI fetches pages or files
  → DuckDB cleans, validates, repairs, rejects, dedupes
  → One Postgres transaction per page writes silver.records, silver.rejects,
    gold aggregates, meta.pipeline_runs, and meta.ingest_state
  → Worker reads tables and returns JSON
  → Dashboard renders dataset overview + System map
```

**Project layout**

```text
datasets/                 manifest per dataset (nyc311, chicago311, example-events, example-inventory)
pipeline/                 extract → DuckDB clean → Neon load CLI
  src/manifest.ts         manifest loader and validation
  src/validate.ts         `datasets validate` command
  src/extract.ts          Socrata and paginated REST fetch, cursors, date helpers
  src/transform.ts        DuckDB rules (JSON/NDJSON/CSV/Parquet) and quarantine output
  src/load.ts             per-page transaction, upserts, gold updates, split dimensions
  src/cli.ts              backfill, incremental, file, dry-run modes
  src/migrate.ts          SQL migration runner
  src/*.test.ts           transform, sources, and database integration tests
apps/worker/              Cloudflare Worker API (Hono, pg, Hyperdrive) + route tests
apps/web/                 Cloudflare Pages dashboard (Vite, React, TanStack Query, Recharts) + tests
db/migrations/            versioned SQL schema
scripts/load-test.mjs     small read-load test for the API
scripts/check-health.mjs  health check used by the alert workflow
data/samples/             sample rows for offline tests
docs/                     architecture, operations, performance, research, datasets, goal
```

**API routes**

| Route | What it returns |
| --- | --- |
| `GET /api/health` | Database status, latest run time, recent failures, running jobs, stale flag |
| `GET /api/datasets` | Registered datasets, with the default dataset marked |
| `GET /api/overview?dataset=<id>` | Totals, dataset manifest, dimensions, latest run |
| `GET /api/daily?dataset=<id>&days=<n>` | Recent daily counts |
| `GET /api/dimension?dataset=<id>&name=<dim>&limit=<n>` | Top values for one dimension |
| `GET /api/runs?dataset=<id>&limit=<n>` | Recent pipeline runs |
| `GET /api/runs/latest?dataset=<id>` | Latest pipeline run |
| `GET /api/system` | Live system totals, capabilities, dataset catalog, progress, schemas, rejects, runs |

</details>

---

## Docs and contributing

- [docs/architecture.md](docs/architecture.md) — data flow, schema, and design
- [docs/operations.md](docs/operations.md) — deploy, secrets, alerts, rollback, retention
- [docs/performance.md](docs/performance.md) — load tests and measured latency
- [docs/datasets.md](docs/datasets.md) — dataset plan and rules
- [docs/research.md](docs/research.md) — stack choices
- [CONTRIBUTING.md](CONTRIBUTING.md) — PR flow, checks, and manifest guide
- [SECURITY.md](SECURITY.md) — reporting and hardening notes
- [TODO.md](TODO.md) — open work

`main` is protected. Every change goes through a pull request with a green `checks` run and squash auto-merge.
No approval is required.

## Data source and license

NYC Open Data, 311 Service Requests from 2020 to Present (dataset `erm2-nwe9`), public data under the NYC Open Data
Terms of Use. Code is under the [MIT license](LICENSE).
