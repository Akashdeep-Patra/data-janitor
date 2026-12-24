# Graph Report

- Generated: 2026-12-24T18:30:46Z
- Root: `/Users/akashdeep/.config/freebuff-desktop/local-projects/b848c1f8-382b-48dc-a9a3-426d341c130f`
- Files: 57
- Nodes: 432
- Edges: 648
- Communities: 49

## God nodes

| Node | Kind | Degree | Location |
|------|------|--------|----------|
| `index.js` | file | 111 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:1 |
| `parseBigIntegerArray` | function | 42 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:466 |
| `main` | function | 39 | pipeline/src/cli.ts:151 |
| `__name` | function | 35 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:7 |
| `parse` | function | 24 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:373 |
| `__toESM` | function | 21 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:37 |
| `architecture.md` | file | 20 | docs/architecture.md:1 |
| `parse` | function | 19 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:1738 |
| `parse` | function | 19 | apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:3314 |
| `TransformEngine` | class | 19 | pipeline/src/transform.ts:199 |

## Communities

### apps/worker/.wrangler/tmp/dev-aqj7Sc (114 nodes)

index.js, load-test.mjs, crypto, dns, events, fs, net, path, stream, string_decoder, tls, util, util/types, // NOTE: Setting this value will cause it to override any other value (such as database or user) defined, PostgresInterval, TypeOverrides2, __commonJS, __copyProps, __esm, __facade_invokeChain__, ... (+94 more)

### pipeline/src (39 nodes)

cli.ts, extract.ts, load.ts, migrate.ts, ./extract.ts, ./load.ts, ./transform.ts, ./types.ts, node:crypto, node:fs, node:fs/promises, node:path, node:stream, node:stream/promises, node:url, pg-copy-streams, log, cleanup, main, parseArgs, ... (+19 more)

### docs (19 nodes)

4.2 Backfill mode, 4.3 Incremental mode, 4.4 Cleaning rules (DuckDB SQL), 4.5 How the data is stored, 2. System context, Architecture and data flow, 4.6 Serving path, 5. API contract, 6. Dashboard, 7. Production topology, 8. Security and privacy, 9. Limits and scaling, 10. Non-goals for this version, 3. Components, 1. Purpose, The Worker's per-request pool, 4. Data flow, 4.1 One page, from source to tables, architecture.md

### docs 2 (17 nodes)

4.1 Run A — concurrency 12, 240 measured requests (+6 warm-up), DB ~2.15M rows, 4.2 Run B — concurrency 24, 480 measured requests (+6 warm-up), DB ~2.65M rows, 4.3 Reproducible script check, 4.4 Reading the results, 5. What was not tested, 6. How to repeat the tests, 2. Correctness checks (done before performance tests), Performance and load test report, 7. Baseline summary, 3. Pipeline throughput on real data, 3.1 Dry-run of one 50,000-row page (fetch + DuckDB clean, no DB write), 3.2 First live backfill page (fetch + clean + Postgres load), 3.3 Steady-state backfill throughput (measured live during the full backfill), 3.4 Database growth while loading real data, 1. Test setup, 4. API read-load tests, performance.md

### db/migrations (17 nodes)

0001_init.sql, text, pipeline_runs_started_idx, service_requests_agency_idx, service_requests_created_idx, service_requests_problem_idx, gold.borough_requests, gold.daily_requests, gold.daily_totals, gold.problem_totals, meta.ingest_state, meta.pipeline_runs, meta.schema_migrations, silver.agencies, silver.problems, silver.rejected_rows, silver.service_requests

### docs 3 (16 nodes)

5. Deploy the Worker, 6. Deploy the dashboard, 7. Scheduled runs with GitHub Actions, 2. Environment variables, 8. Verification checklist, Operations and production runbook, 9. Observability and quotas, 10. Runbook, 11. Production hardening checklist, 3. Create the database and load data, 3.1 Create a Neon project, 3.2 Apply schema, 3.3 Pipeline commands, 1. Prerequisites, 4. Local development, operations.md

### apps/web/src (16 nodes)

App.tsx, api.ts, ./api, recharts, App, Kpi, fmtDateTime, fmtDay, percent, shortDay, fetchBoroughs, fetchDaily, fetchOverview, fetchRuns, fetchTopProblems, getJson

### (root) (14 nodes)

Guardrails that make this portable, Tested behavior, Start a new repository, Using icm-agent-memory with different agent harnesses, Auto-detect the harness, Claude Code, Cursor, Codex, Gemini CLI, Any other harness, Quick reference, Self-contained binary, Commands every harness can use, HARNESSES.md

### (root) 2 (12 nodes)

Current status, Data source, Data Janitor, What it does, What it showcases, System at a glance, Repository map, Quickstart (local, no cloud account), Quickstart (with Neon), Goal card — Data Janitor (Weeks 1–3), README.md, goal.md

### docs 4 (12 nodes)

4. What is automated and what stays human, 2. Where it sits in the engineering stack, 5. Neon and Cloudflare agent setup (current machine), 6. Guardrails that make agent work safe here, 7. CI/CD pipeline, 8. Extending the project with an agent, 9. Handoff checklist for a new agent session, How Data Janitor fits the engineering stack and agentic workflow, 1. What this project is, in one paragraph, 3. How the project supports AI agents, The agent loop used on this project, agentic-workflow.md

### docs 5 (12 nodes)

7. Free-tier budget (December 2026), 8. Risks and mitigations, 9. References, Research: design, approaches, options and stack, 2. Design approaches considered, 3. Why the serving layer is split, 4. Language and engine decision (data-driven), Measurements from this project, 1. What "production-grade" means here, 5. Industry stack vs this project, 6. Hyperdrive and database access decisions, research.md

### apps/worker/src (12 nodes)

db.ts, index.ts, ./db, hono, pg, createPool, db, mapRun, createPool, db, latestRun, mapRun

### (root) 3 (11 nodes)

Built-in graph engine, Cleanup, License, Compatible agents, icm-guide, Commands, Guardrails, Usage, What it does, Lesson memory, SKILL.md

### graphify-out/memory (11 nodes)

Verification log (2026-12-24), Testing, Environment quirks, Test strategy, LESSONS.md, CONTEXT.md, - [2026-12-24] [04-testing] [pinned] Verified 2026-12-24: `typecheck` passes, 2 DuckDB transform tests pass, web build succeeds, fixture dry-run 40/40, 50k l..., - [2026-12-24] [04-testing] [pinned] Neon project `data-janitor` (`broad-waterfall-83658554`, `aws-us-east-1`) migrated; Hyperdrive `janitor-db` created; Wor..., - [2026-12-24] [04-testing] Load-test concurrency loop must increment the shared index before `await`; otherwise workers duplicate requests and counts are wr..., - [2026-12-24] [04-testing] [pinned] Local pnpm shim is broken; run pnpm commands with `npx --yes pnpm@10` until the pnpm install is repaired., - [2026-12-24] [05-reflection] Docs written: README, `docs/architecture.md`, `docs/operations.md`, `docs/performance.md`, `docs/agentic-workflow.md`, `docs/r...

### docs 6 (10 nodes)

5. How to swap the dataset, 2. Candidates considered, Dataset plan and cleaning rules, 3. Chosen dataset: NYC 311 Service Requests, Fields read from the API, 1. Selection criteria, Extraction modes, Cleaning outcomes, 4. Observed results on real data, datasets.md

### icm/03-implementation (9 nodes)

Implementation, Commands, Conventions, Code structure, Decisions, CONTEXT.md, - [2026-12-24] [03-implementation] Hyperdrive must use the direct Neon string, not the pooled one. Local Worker uses `apps/worker/wrangler.local.toml` withou..., - [2026-12-24] [03-implementation] Run pipeline from repo root as `npx --yes pnpm@10 pipeline -- ...`; relative `--file` paths resolve from repo root first. ..., - [2026-12-24] [03-implementation] Socrata timestamps are local `America/New_York`; convert with DuckDB `AT TIME ZONE`. `complaint_type` maps to `problem`. G...

### apps/worker/.wrangler/tmp/bundle-ftkVmM (9 nodes)

middleware-loader.entry.ts, /Users/akashdeep/.config/freebuff-desktop/local-projects/b848c1f8-382b-48dc-a9a3-426d341c130f/apps/worker/.wrangler/tmp/bundle-ftkVmM/middleware-insertion-facade.js, /Users/akashdeep/.config/freebuff-desktop/local-projects/b848c1f8-382b-48dc-a9a3-426d341c130f/node_modules/.pnpm/wrangler@4.177.0_@types+node@24.19.5/node_modules/wrangler/templates/middleware/common.ts, __Facade_ScheduledController__, wrapExportedHandler, wrapWorkerEntrypoint, __facade_invoke__, __facade_register__, wrapExportedHandler

### icm/02-planning (8 nodes)

Planning, Stack decisions (details in `docs/research.md`), Steps, Trade-offs, Approach, CONTEXT.md, - [2026-12-24] [02-planning] [pinned] Design is incremental per-page ELT: resumable `:id` backfill cursor, watermark + lookback incremental, 90-day silver wi..., - [2026-12-24] [02-planning] [pinned] Stack is TypeScript + DuckDB `2.0.1-r.2`: 50k-row dry-run used 1.81 s CPU vs 11.16 s wall; steady live backfill ~3,065 ...

### (root) 4 (7 nodes)

icm-agent-memory canonical agent rules, Guardrails, ICM stages, Design limits and current behavior, Commands, Files, ICM_RULES.md

### icm/01-problem (7 nodes)

Constraints, Starting Point, Problem, Done means, Goal, CONTEXT.md, - [2026-12-24] [01-problem] [pinned] Data Janitor goal: full NYC 311 history (23.6M rows) -> DuckDB SQL cleaning -> Neon free Postgres + Cloudflare Worker AP...

### pipeline/src 2 (7 nodes)

transform.ts, @duckdb/node-api, TransformEngine, asNumber, columnsLiteral, lit, prepSql

### icm/05-reflection (5 nodes)

Improvements, Reflection, Lessons learned, What worked, CONTEXT.md

### apps/web/src 2 (5 nodes)

main.tsx, ./App, @tanstack/react-query, react, react-dom/client

### pipeline/src 3 (5 nodes)

transform.test.ts, node:assert/strict, node:os, node:test, parseDbTimestamp

### .cursor/rules (4 nodes)

Commands, Guardrails, icm-agent-memory, icm-agent-memory.mdc

### (root) 5 (4 nodes)

Skill, icm-agent-memory, Rules, CLAUDE.md

### apps/worker/.wrangler/tmp/bundle-ftkVmM 2 (4 nodes)

middleware-insertion-facade.js, /Users/akashdeep/.config/freebuff-desktop/local-projects/b848c1f8-382b-48dc-a9a3-426d341c130f/apps/worker/src/index.ts, /Users/akashdeep/.config/freebuff-desktop/local-projects/b848c1f8-382b-48dc-a9a3-426d341c130f/node_modules/.pnpm/wrangler@4.177.0_@types+node@24.19.5/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts, /Users/akashdeep/.config/freebuff-desktop/local-projects/b848c1f8-382b-48dc-a9a3-426d341c130f/node_modules/.pnpm/wrangler@4.177.0_@types+node@24.19.5/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts

### apps/web (3 nodes)

vite.config.ts, @vitejs/plugin-react, vite

### (root) 6 (2 nodes)

icm-agent-memory - agent instructions, AGENTS.md

### (root) 7 (2 nodes)

icm-agent-memory, GEMINI.md

### .github/workflows (1 nodes)

pipeline.yml

### apps/web 2 (1 nodes)

index.html

### apps/web 3 (1 nodes)

package.json

### apps/web/src 3 (1 nodes)

styles.css

### apps/web/src 4 (1 nodes)

vite-env.d.ts

### apps/web 4 (1 nodes)

tsconfig.json

### apps/worker (1 nodes)

package.json

### apps/worker 2 (1 nodes)

tsconfig.json

### apps/worker 3 (1 nodes)

wrangler.local.toml

### apps/worker 4 (1 nodes)

wrangler.toml

### data/raw (1 nodes)

nyc311-2026-12-24T14-50-22-501Z.json

### data/samples (1 nodes)

nyc311-sample.json

### icm (1 nodes)

auto.json

### (root) 8 (1 nodes)

package.json

### pipeline (1 nodes)

package.json

### pipeline/src 4 (1 nodes)

types.ts

### pipeline 2 (1 nodes)

tsconfig.json

### (root) 9 (1 nodes)

pnpm-lock.yaml

### (root) 10 (1 nodes)

pnpm-workspace.yaml

## Edges by relation

- `calls`: 233
- `contains`: 330
- `imports`: 64
- `rationale`: 1
- `references`: 20

## Rationale and doc notes

- // NOTE: Setting this value will cause it to override any other value (such as database or user) defined (apps/worker/.wrangler/tmp/dev-aqj7Sc/index.js:1055)

## Interactive view

Open `graphify-out/graph.html` in a browser to explore the graph. Use `icm graph query`, `path`, `explain`, or `affected` from the terminal.
