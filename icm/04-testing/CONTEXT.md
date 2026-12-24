# Testing

## Test strategy
- Pipeline cleaning tests in `pipeline/src/transform.test.ts` (`node:test` via `tsx --test`): edge cases
  (placeholders, bad ZIP, bad coordinates, bad closed date, duplicate key, rejects).
- Dry run against the committed 40-row fixture proves extract + clean without a database.
- Checks: `pnpm typecheck` (pipeline, worker, web), `pnpm test`, web `pnpm build`.
- Live checks after Neon is connected: migrate twice, bounded backfill pages resume, fixture load twice
  adds 0 rows, gold sums match, Worker endpoints + CORS, load test script.
- No Worker integration tests or UI automation yet; add Worker tests on a Neon branch.

## Verification log (2026-12-24)
- `pnpm typecheck`: passed. `pnpm test`: 2 tests passed. Web build: succeeded.
- Fixture dry-run: 40/40 accepted, 0 rejected, 0 duplicates, 0 repairs.
- Live dry-run 250 rows: 250/250 accepted. Live dry-run 50,000 rows: 50,000/50,000 accepted, 53 invalid
  closure dates repaired; 11.16 s wall, 1.81 s CPU.
- Bounded backfill: 250 + 250 rows added; cursor resumed correctly.
- Fixture load twice: +40 then +0 added; gold totals matched at 540 across all four gold tables.
- Backfill steady state: +200,000 rows in 65 s (~3,065 rows/s); DB 15 MB at 2.9M rows.
- Load tests against live Worker: 246 requests (c=12) and 486 requests (c=24), 0 errors, p50 ~116–120 ms,
  p95 ~560–570 ms, p99 ~700–800 ms. `scripts/load-test.mjs` verified with 60 requests (c=12), 0 errors,
  p50 128.6 ms, p95 537.8 ms.
- CORS: allowed Pages origin gets the header; other origins get none; preflight 204.
- Pages HTML HTTP 200. Dashboard was not visually reviewed; only network responses and build were checked.
- Not yet tested: final state after full backfill, incremental mode with the 90-day silver window filled,
  cold-start latency after idle, Worker integration tests.

## Environment quirks
- Global `pnpm` shim is broken; use `npx --yes pnpm@10`.
- Node 24.19.0; system Python 3.9 (unused).
- `icm` at `~/.local/bin/icm` (v1.3.3); `neonctl` via `npx --yes neonctl` signed in as adeep8961@gmail.com;
  Wrangler 4.177.0 logged in.
- `pg` prints a harmless SSL warning about `sslmode=require`; `uselibpqcompat=true` silences it.
- Cloudflare caches CORS responses for 60 s; use a cache-buster when testing an origin change.
