# Data Janitor

Data Janitor turns a large, messy public dataset into clean, typed data and a small public dashboard.

It is **dataset-agnostic**: a JSON manifest in `datasets/` declares the source, field rules, dimensions, and
dashboard text. One pipeline, schema, API, and dashboard then serve any dataset that fits the manifest.
The first dataset is **NYC 311 Service Requests** (about 23.6 million rows); a second CSV dataset
(`example-events`) proves the same path works for a different shape.
Everything runs on free plans. No credit card is needed.

| Item | Link |
| --- | --- |
| Live dashboard | https://data-janitor-6bu.pages.dev |
| API | https://janitor-api.adeep8961.workers.dev/api/health |
| Architecture | [docs/architecture.md](docs/architecture.md) |
| Production runbook | [docs/operations.md](docs/operations.md) |
| Performance and load tests | [docs/performance.md](docs/performance.md) |
| Agent workflow | [docs/agentic-workflow.md](docs/agentic-workflow.md) |
| Research and stack decision | [docs/research.md](docs/research.md) |
| Dataset plan and rules | [docs/datasets.md](docs/datasets.md) |
| Goal card | [docs/goal.md](docs/goal.md) |
| Pending work | [TODO.md](TODO.md) |

## What it does

- Fetches NYC 311 rows from the public Socrata API in pages of 50,000 rows.
- Cleans each page with SQL in DuckDB: required fields, dates, placeholders, casing, ZIP codes, coordinates, and duplicates.
- Rejects bad rows into a quarantine table with reasons. Repairs risky fields to `NULL` and keeps the row.
- Loads clean rows into Postgres in one transaction per page:
  - full-history aggregates in `gold.*`,
  - the latest 90 days of detail rows in `silver.service_requests`,
  - dimensions, rejects, and run logs in `silver.*` and `meta.*`.
- Reads the dataset manifest (`datasets/<id>.json`) for source, fields, cleaning rules, dimensions, and dashboard labels.
- Exposes read-only JSON endpoints from a Cloudflare Worker, with `?dataset=<id>` on data routes.
- Shows one dashboard page: total requests, date range, agencies, problem types, daily volume, borough split, top problems, latest run quality, and recent runs.
- Runs a full backfill that can stop and resume. It runs a daily incremental update around a saved watermark.
- Keeps agent memory in the repo with ICM (`icm/`, lessons, graph).

## What it showcases

1. **A real pipeline, not a notebook.** Extract, clean, validate, load, log, resume.
2. **Data quality you can see.** Rejects have reasons. Repairs are counted. Each run is logged.
3. **A large real dataset on free tiers.** 23.6M rows go through DuckDB. Neon holds only what the dashboard needs.
4. **Modern edge serving.** Worker + Hyperdrive pooling + Neon, with a strict CORS allowlist.
5. **Production habits.** Versioned SQL migrations, environment separation, per-page transactions, checkpoints, load tests.
6. **Agent-ready engineering.** Plain-file memory, clear runbook, repeatable checks, and Neon skills/MCP setup notes.

## System at a glance

```mermaid
flowchart LR
  S["NYC Open Data<br/>311 API"] -->|"pages of 50,000 rows"| P["Pipeline CLI<br/>TypeScript"]
  P --> D["DuckDB SQL<br/>clean, validate, dedupe"]
  D -->|"accepted rows"| L["Page loader<br/>one transaction"]
  D -->|"rejected rows + reasons"| R["silver.rejected_rows"]
  L --> DB[("Neon Postgres<br/>silver + gold + meta")]
  W["Cloudflare Worker<br/>Hono + pg"] -->|"SQL via Hyperdrive"| DB
  WEB["Cloudflare Pages<br/>React dashboard"] -->|"GET /api/*"| W
  GH["GitHub Actions<br/>daily cron"] -.->|"incremental run"| P
```

For the full diagram, data flow, sequence diagram, and table definitions, read [docs/architecture.md](docs/architecture.md).

## Repository map

```text
README.md                 project entry point
docs/                     design, operations, performance, research, dataset, goal
datasets/                 dataset manifests: nyc311.json, example-events.json
pipeline/                 extract -> DuckDB clean -> Neon load CLI, tests, migrator
  src/extract.ts          Socrata page fetch, backfill/incremental cursors
  src/transform.ts        DuckDB cleaning rules and quarantine output
  src/load.ts             per-page Postgres transaction, upserts, gold updates
  src/cli.ts              backfill, incremental, file, dry-run modes
  src/migrate.ts          SQL migration runner
  src/transform.test.ts   cleaning tests on the sample and edge cases
apps/worker/              Cloudflare Worker JSON API (Hono, pg, Hyperdrive)
apps/web/                 Cloudflare Pages dashboard (Vite, React, TanStack Query, Recharts)
db/migrations/            versioned SQL schema
scripts/load-test.mjs     small read-load test for the API
data/samples/             40 real NYC 311 rows and a small CSV events sample
.github/workflows/        daily pipeline workflow
icm/, graphify-out/       ICM agent memory, lessons, code graph
```

## Quickstart (local, no cloud account)

Requires Node 24 and pnpm 10. On this machine the `pnpm` shim is broken; use `npx --yes pnpm@10` in its place.

```bash
npx --yes pnpm@10 install
npx --yes pnpm@10 typecheck
npx --yes pnpm@10 test
npx --yes pnpm@10 pipeline -- --file data/samples/nyc311-sample.json --dry-run   # NYC sample, no database
npx --yes pnpm@10 pipeline -- --dataset example-events --file data/samples/events.csv --dry-run
npx --yes pnpm@10 --filter @janitor/web build
node scripts/load-test.mjs                            # optional: load test the live API
```

## Quickstart (with Neon)

```bash
cp .env.example .env        # set DATABASE_URL (pooled Neon string)
npx --yes pnpm@10 migrate
npx --yes pnpm@10 pipeline -- --backfill              # full history, resumable
npx --yes pnpm@10 pipeline -- --incremental           # after backfill: daily update
npx --yes pnpm@10 pipeline -- --file data/samples/nyc311-sample.json --dry-run
```

Local app servers:

```bash
cp apps/worker/.dev.vars.example apps/worker/.dev.vars   # set DATABASE_URL
npx --yes pnpm@10 dev:worker   # http://127.0.0.1:8787
npx --yes pnpm@10 dev:web      # http://127.0.0.1:5173
```

Production deployment steps are in [docs/operations.md](docs/operations.md).

## Contributing and branch guardrails

`main` is protected by a GitHub ruleset named `main-pr-only`:

- No direct pushes, force pushes, or branch deletion on `main`.
- Every change goes through a pull request.
- A pull request needs one approving review and a green `checks` run from `.github/workflows/ci.yml`.
- Only squash merges are allowed, with linear history.
- `auto-merge.yml` turns on squash auto-merge after an approving review, so the PR merges when checks pass.
- Repo settings allow only squash merges, auto-merge, and branch deletion after merge.

For a solo maintainer, GitHub does not let the author approve their own PR. Add a collaborator or a second
account as reviewer. See `.github/PULL_REQUEST_TEMPLATE.md` for the check list.

## Current status

- Neon project, Hyperdrive config, Worker, and Pages dashboard are live and verified.
- Full backfill is running in the background and saves its cursor after every 50,000-row page.
- Fixture and edge-case cleaning tests pass. Small live loads, idempotent reloads, and API read-load tests pass.
- The GitHub Actions workflow is in the repo but not active until the repo is pushed and the `DATABASE_URL` secret is added.
- No auth. The dashboard is public and read-only. No address, city, or narrative fields are stored.

## Data source

NYC Open Data, 311 Service Requests from 2020 to Present (dataset `erm2-nwe9`), public data under the NYC Open Data Terms of Use. The repo also contains agent memory files from ICM (`icm-agent-memory`).
