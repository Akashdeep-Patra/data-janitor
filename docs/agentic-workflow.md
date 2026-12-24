# How Data Janitor fits the engineering stack and agentic workflow

## 1. What this project is, in one paragraph

Data Janitor is a production-shaped data pipeline and dashboard. A scheduled or local script pulls a large
public dataset (NYC 311), cleans every row with explicit rules in DuckDB, and loads the results into Neon
Postgres in small, safe steps. A Cloudflare Worker serves small read-only JSON answers from Postgres, and a
Cloudflare Pages dashboard shows them. The whole system runs on free tiers and shows the full path from messy
raw data to a trustworthy public page.

## 2. Where it sits in the engineering stack

```mermaid
flowchart TB
  subgraph L7["Presentation"]
    WEB["Cloudflare Pages dashboard"]
    USER["Reader / client / reviewer"]
  end
  subgraph L6["Serving API"]
    WK["Cloudflare Worker (Hono)"]
    HD["Hyperdrive pool"]
  end
  subgraph L5["Serving database"]
    PG[("Neon Postgres<br/>silver window + gold aggregates + meta")]
  end
  subgraph L4["Transform engine"]
    DUCK["DuckDB SQL<br/>clean, validate, dedupe"]
  end
  subgraph L3["Ingestion and orchestration"]
    CLI["Pipeline CLI (TypeScript)"]
    GH["GitHub Actions (cron + manual)"]
  end
  subgraph L2["Source"]
    NYC["NYC Open Data 311 API"]
  end
  subgraph L1["Agent and operations context"]
    ICM["ICM memory (icm/)"]
    DOCS["docs/ runbooks and design"]
    CHECKS["typecheck, tests, load tests, migrations"]
  end

  USER --> WEB
  WEB --> WK
  WK --> HD
  HD --> PG
  PG --> CLI
  DUCK --> CLI
  CLI --> PG
  CLI --> DUCK
  GH --> CLI
  NYC --> CLI
  ICM --- CLI
  DOCS --- CLI
  CHECKS --- CLI
```

In a company, this is the **data platform or analytics engineering layer**: ingest, clean, validate, store,
serve, and observe. It is also a **template** for any "customer sent us a messy export" job, and a
**portfolio proof** that shows production habits, not only a script.

## 3. How the project supports AI agents

Agents work best when the repo tells them what is true, how to check work, and where the limits are.
Data Janitor gives agents:

| Need | Artifact in this repo |
| --- | --- |
| What and why | `README.md`, `docs/goal.md`, `docs/architecture.md` |
| Exact decisions and options | `docs/research.md`, `docs/datasets.md` |
| Safe actions | `docs/operations.md` runbook, `--dry-run`, `--limit`, page transactions, resume cursor |
| Fast checks | `pnpm typecheck`, `pnpm test`, fixture dry-run, `scripts/load-test.mjs` |
| Memory across sessions | `icm/01-problem` … `05-reflection`, `graphify-out/memory/LESSONS.md`, `AGENTS.md` |
| Live verification | Public Worker endpoints and Pages dashboard |
| Mirroring work | `.github/workflows/pipeline.yml` |

### The agent loop used on this project

```mermaid
flowchart LR
  A["Goal<br/>dbs-goal card"] --> B["Load context<br/>ICM + README + docs"]
  B --> C["Research and choose stack"]
  C --> D["Build in small steps"]
  D --> E["Verify locally<br/>typecheck, tests, dry-run"]
  E --> F["Deploy and measure<br/>Neon, Worker, Pages, load test"]
  F --> G["Record findings<br/>ICM lessons, docs"]
  G --> A
```

Typical session start:

```bash
icm session                 # load rules, stage context, lessons
icm recall                  # review saved lessons
npx --yes pnpm@10 typecheck
npx --yes pnpm@10 test
```

After verified work:

```bash
icm remember "verified fact or lesson" 04-testing
icm graph update .
icm clean
```

## 4. What is automated and what stays human

| Step | Who runs it | Notes |
| --- | --- | --- |
| Research, design, code changes | Agent | Works in the repo, shows checks |
| Local checks | Agent | Typecheck, tests, dry-run, build |
| Schema migration | Agent or CI | `pnpm migrate` is idempotent |
| Bounded loads and dry-runs | Agent | Safe limits; no destructive reset without approval |
| Full backfill / reset | Human approves | Writes many rows to the live DB; `--reset` clears tables |
| Worker and Pages deploy | Human approves | Changes public endpoints |
| Secrets and credentials | Human | Never written to repo or chat |
| Production data deletion, DNS, billing | Human only | Out of scope for an agent |
| Daily incremental run | GitHub Actions | After the repo is pushed and secrets are set |

## 5. Neon and Cloudflare agent setup (current machine)

- **Neon CLI** is signed in with profile `DEFAULT` as `adeep8961@gmail.com` (free plan). The project is
  `data-janitor` (`broad-waterfall-83658554`).
- **Neon skills + MCP** are installed for **Cursor**, not Freebuff. The Neon CLI does not list Freebuff as a
  supported agent. Installed pieces:
  - 7 user-level skills: `neon`, `neon-ai-gateway`, `neon-auth`, `neon-functions`, `neon-object-storage`,
    `neon-postgres`, `neon-realtime`.
  - MCP server `https://mcp.neon.tech/mcp` in `~/.cursor/mcp.json`, using OAuth on first use. **No API key
    was created** by this setup.
- **Cloudflare** is used through Wrangler OAuth and Cloudflare's connected app in Freebuff. Wrangler is
  logged in to a Cloudflare account that has two accounts; deploy commands must pass `CLOUDFLARE_ACCOUNT_ID`.
- **ICM** (`icm-agent-memory`, v1.3.3) lives in the repo (`icm/`, `graphify-out/`). Rule files for several
  harnesses are generated (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursor/rules/`).
- **GitHub** is connected in Freebuff, but this repo has no commit, remote, or push yet. That is why the
  scheduled workflow is not active.

## 6. Guardrails that make agent work safe here

1. **Checkpoints.** Every committed backfill page saves its cursor. A stopped run resumes without duplicating
   counts.
2. **One transaction per page.** A failed load rolls back; the old data stays readable.
3. **New keys only add to gold.** Re-fetching a lookback window does not double count.
4. **Bounded inputs.** API `days`, `limit`, and page size have hard limits. `--limit` caps any run.
5. **Dry-run first.** `--dry-run` proves cleaning rules without writing to Postgres.
6. **No write API.** The Worker has read-only routes. The public surface is small.
7. **CORS allowlist.** Production allows only the Pages origin.
8. **Secrets stay outside git.** `.env`, `.dev.vars`, and `.wrangler` are ignored.
9. **Reversible deploys.** Pages keeps old deployments; the pipeline can rebuild from the source dataset.
10. **Record lessons only after checks pass.** ICM lessons hold verified facts.

## 7. CI/CD pipeline

```mermaid
flowchart LR
  DEV["Developer / agent<br/>local branch"] --> PR["Pull request<br/>(recommended: CI checks)"]
  PR --> MAIN["main branch"]
  MAIN --> CI["GitHub Actions:<br/>install, typecheck, test, migrate"]
  CI --> INC["Pipeline incremental run"]
  MAIN --> WRK["Manual: wrangler deploy Worker"]
  MAIN --> PGS["Manual: build + pages deploy"]
  INC --> DB[("Neon")]
  WRK --> DB
  PGS --> USER["Public dashboard"]
```

The workflow file only runs the data job today. The same commands can be copied into a pull-request check:
`install --frozen-lockfile`, `typecheck`, `test`, `build`.

## 8. Extending the project with an agent

To swap the dataset (for example Chicago 311 or CFPB complaints):

1. Add a page fetcher in `pipeline/src/extract.ts` or a new source module that returns rows in the same shape
   or a new typed shape.
2. Update the column map and cleaning SQL in `pipeline/src/transform.ts` (or add a migration and new loader).
3. Update gold grouping and Worker queries only where the dashboard story changes.
4. Add or update tests with real sample rows.
5. Run dry-run, fixture load, bounded live load, and totals checks.
6. Update `docs/datasets.md` and `docs/architecture.md`.

To add another scheduled job or alerts, keep the same pattern: small script, clear checks, idempotent write,
log row, documented runbook.

## 9. Handoff checklist for a new agent session

- [ ] Read `AGENTS.md` / run `icm session`.
- [ ] Read `README.md`, `docs/architecture.md`, and `docs/operations.md`.
- [ ] Check `meta.pipeline_runs` and `meta.ingest_state` if a backfill was running.
- [ ] Run `typecheck` and `test` before editing.
- [ ] Use `npx --yes pnpm@10` on this machine (pnpm shim is broken).
- [ ] Do not print or commit secrets from `.env` or `.dev.vars`.
- [ ] Confirm before destructive or public changes (`--reset`, deploys, git push).
- [ ] Record verified lessons with ICM after the work passes checks.
