# Goal card — Data Janitor (Weeks 1–3)

Status: **delivered on free tiers; full NYC 311 backfill complete.**

- **Deliverable:** A worked proof project: one messy public dataset (NYC 311 Service Requests) is cleaned by a
  script, loaded into Postgres through an incremental pipeline, and shown on a small hosted dashboard. The
  repo includes architecture, operations, performance, research, dataset, and goal docs, plus ICM agent memory.
- **User:** Akashdeep, as the builder of a 3-week portfolio proof ("turn a customer's bad export into
  something usable"). Later readers: hiring reviewers, clients with messy exports, and agents working in the
  repo.
- **Scope and spec (as built):**
  - Hosting: Neon free Postgres + Cloudflare Worker (Hono, Hyperdrive) + Cloudflare Pages (React). No card.
  - Transform: DuckDB SQL per 50k-row page, with explicit rules, repairs, rejects, and dedupe.
  - Storage: `silver` (recent 90-day detail window, dimensions, quarantine), `gold` (full-history
    aggregates), `meta` (run log, ingest checkpoint, migrations).
  - Loading: one transaction per page; backfill with a resumable `:id` cursor; incremental with a watermark
    and lookback window; new keys only add to gold counts.
  - Serving: read-only Worker endpoints with CORS allowlist; one dashboard page with quality and run history.
  - Automation: daily GitHub Actions workflow (needs repo push + secret to activate).
  - Docs: README, architecture with diagrams, operations runbook, performance report, research, datasets.
  - Memory: ICM (`icm/01-problem` … `05-reflection`, lessons, code graph).
- **Completion condition:** Docs exist and cover production-grade design, design approaches, options,
  industry stack, project stack, datasets, and architecture. `pnpm install`, `pnpm typecheck`, `pnpm test`,
  `pnpm build` pass. A hosted dashboard URL is backed by real cleaned rows. **Met.**
- **Evidence:**
  - Live dashboard: https://data-janitor-6bu.pages.dev
  - Live API: https://janitor-api.adeep8961.workers.dev/api/health
  - Neon project `data-janitor` (`broad-waterfall-83658554`, `aws-us-east-1`), migrated.
  - Hyperdrive `janitor-db` (`c6ba94e823664535a97c47c40293ec21`), Worker and Pages deployed.
  - Fixture load 40 rows, repeat load added 0; bounded 250-row backfill pages resumed correctly; gold totals
    matched (540) on the verified test set.
  - Full NYC 311 backfill complete: 23,585,284 clean rows (42 rejects of 23,585,326 source rows), 2,549 days (2019-12-31 to 2026-12-22 local), 979,534 rows in the 90-day silver window, database 498 MB, latest run `succeeded` (batch `0f226616-8ab5-4e74-9fd4-6b38381580c4`, finished 2026-12-24T23:39:36 UTC).
  - Live backfill throughput: about 2,500–3,065 rows/s steady state; final resumed segment loaded 2,985,326 rows in 60 pages with 0 rejects.
  - Read-load tests on the completed dataset: 120 requests at concurrency 12, 0 errors, p50 133.5 ms, p95 826.4 ms, p99 1,258.4 ms.
  - Second dataset Chicago 311 verified live with a bounded 2,000-row load (0 rejects, backfill not finished).
  - Health check: all 15 runs in the last 24 hours succeeded; `/api/health` reports `stale: false`.
- **Constraints:** Neon free plan, Cloudflare Workers free, Cloudflare Pages free, no card, public data only.
- **Assumptions:**
  - NYC 311 Service Requests (2020–present) is the primary dataset; alternatives are in `docs/datasets.md`.
  - TypeScript + DuckDB SQL was chosen after comparing TypeScript, Python, Go, and Rust (see
    `docs/research.md`).
  - Full raw history is not stored in Neon Free (1 GB). Raw page JSON is temporary; 90 days of clean detail
    rows are kept in silver; full-history aggregates live in gold.
  - No auth; public read-only dashboard; no address, city, or narrative fields stored.
- **Next steps:**
  - See `TODO.md` for the short pending list.
  - Custom domain and Cloudflare zone cache rules are blocked: the Cloudflare account has no zone.
  - Optional: run the full Chicago 311 backfill (15.2M rows) from its saved cursor.
  - Optional: prune legacy rejects and add edge caching after a domain exists.
