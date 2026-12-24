# Problem

## Goal
Data Janitor (weeks 1–3): turn NYC 311 Service Requests (23.6M rows) into clean, typed data and a small hosted
dashboard. Full goal card: `docs/goal.md`.

- Dataset: NYC 311 Service Requests (2020–present), full history in 50k-row pages.
- Hosting: Neon free Postgres + Cloudflare Worker (Hono + Hyperdrive) + Cloudflare Pages. No credit card.
- Proof: the repo shows how a messy feed becomes usable, with rules, rejects, run history, benchmark numbers,
  and a public dashboard.

## Constraints
- Free tiers only; no card. R2 is excluded (needs an R2 subscription/payment method).
- Public open data only; no address, city, or narrative fields in silver.
- Single public read-only dashboard; no auth.
- Agent memory: ICM (`icm-agent-memory` 1.3.3) in this repo; read `ICM_RULES.md`, run `icm session` at start,
  update `icm/*/CONTEXT.md`, save lessons with `icm remember`.

## Starting Point
- Empty project folder, git initialized, ICM initialized, docs under `docs/`.
- Pipeline, Worker, web app, migrations, and load-test script exist.
- Neon project `data-janitor` (`broad-waterfall-83658554`, `aws-us-east-1`) migrated.
- Hyperdrive `janitor-db` created; Worker and Pages deployed.

## Done means
- `pnpm typecheck`, `pnpm test`, and web build pass.
- Worker and Pages serve real cleaned data; docs cover architecture, operations, performance, research.
- Full backfill completes and the daily incremental workflow is activated (needs repo push + GitHub secret).
