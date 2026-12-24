# Goal card — Data Janitor (Weeks 1–3)

Status: **delivered on free tiers; full backfill in progress.**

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
  - Live backfill: about 3,065 rows/s steady state; full 23.6M-row run is in progress and checkpointed per page.
  - Read-load tests: 0 errors at concurrency 12 and 24; p50 about 116–130 ms.
- **Constraints:** Neon free plan, Cloudflare Workers free, Cloudflare Pages free, no card, public data only.
- **Assumptions:**
  - NYC 311 Service Requests (2020–present) is the primary dataset; alternatives are in `docs/datasets.md`.
  - TypeScript + DuckDB SQL was chosen after comparing TypeScript, Python, Go, and Rust (see
    `docs/research.md`).
  - Full raw history is not stored in Neon Free (1 GB). Raw page JSON is temporary; 90 days of clean detail
    rows are kept in silver; full-history aggregates live in gold.
  - No auth; public read-only dashboard; no address, city, or narrative fields stored.
- **Next steps:**
  - See `TODO.md` for the full pending list.
  - Merge the dataset-agnostic PR (`datasets/*.json` manifests, generic tables/API/dashboard), then reload
    `nyc311` into the generic tables and finish the backfill.
  - Add a read-only Neon role for the Worker and point Hyperdrive at it; add Worker tests on a Neon branch.
  - Record the final reflection in `icm/05-reflection` after rollout.
