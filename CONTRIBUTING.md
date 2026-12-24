# Contributing

Thanks for helping. This repo uses a PR-only flow.

## Pull requests

- `main` is protected. Direct pushes, force pushes, and deletion are blocked.
- Open a branch, push it, and open a pull request.
- CI (`checks`) must pass: install, manifest validation, typecheck, tests, and web build.
- Auto-merge turns on when the PR opens or updates. It squash-merges into `main` after `checks` passes.
- Only squash merges are allowed. Branches are deleted after merge.

## Local checks

```bash
npx --yes pnpm@10 install
npx --yes pnpm@10 validate
npx --yes pnpm@10 typecheck
npx --yes pnpm@10 test
npx --yes pnpm@10 build
```

## Add a dataset

1. Add `datasets/<id>.json` using `schemaVersion: 1`. Start from `datasets/nyc311.json` or
   `datasets/example-events.json`.
2. Declare `source`, at least one key field, optional date field, field rules, dimensions, and `dashboard`.
3. Run `npx --yes pnpm@10 validate`.
4. Dry-run and load:

```bash
npx --yes pnpm@10 pipeline -- --dataset <id> --file <path> --dry-run
npx --yes pnpm@10 pipeline -- --dataset <id> --backfill
```

5. Add a test in `pipeline/src/transform.test.ts` if the rules are new.

## Code layout

- `pipeline/` — TypeScript CLI, manifests, DuckDB transform, Neon loader, migrations.
- `apps/worker/` — Cloudflare Worker API (Hono + Hyperdrive + pg).
- `apps/web/` — Cloudflare Pages dashboard (Vite + React + Recharts).
- `db/migrations/` — versioned SQL schema.
- `docs/` — design, operations, performance, research, datasets, goal.
- `datasets/` — manifests. `data/samples/` — small fixtures for offline tests.

Secrets stay out of commits. See `SECURITY.md`.
