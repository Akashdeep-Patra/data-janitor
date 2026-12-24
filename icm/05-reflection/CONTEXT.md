# Reflection

## What worked
- ICM folders give a clear path from goal to reflection; lessons live in the repo.
- Measuring CPU vs wall time showed the language was not the bottleneck, which made TypeScript + DuckDB SQL
  an evidence-based choice instead of a preference.
- One transaction per page with gold counts on insert only (`xmax = 0`) made re-fetch safe and kept totals
  correct after repeated runs.
- Storing gold aggregates instead of full history kept Neon at 15 MB for 2.9M rows on the free plan.
- Hyperdrive with a short-lived `pg` pool per request fixed local hangs and matches the production path.

## Improvements
- Finish the full backfill, then repeat the read-load tests and fill in the final numbers in
  `docs/performance.md`.
- Add Worker integration tests against a Neon branch; current tests cover only cleaning.
- Create a read-only Neon role for Hyperdrive instead of using the owner connection.
- Activate GitHub Actions: commit/push repo and add secrets.
- Review the dashboard visually (layout and mobile widths) once; only network checks were done so far.

## Lessons learned
- Verify a load-test script after writing it: the first version incremented the shared request index after
  `await`, causing duplicate hits and miscounted totals. Increment before awaiting.
- Give Hyperdrive the direct Neon string, not the pooled one; use `wrangler.local.toml` for local dev
  because local Hyperdrive emulation rejects remote databases.
- New records arrive in `:id` order, so the 90-day silver window fills late in the backfill even while gold
  aggregates grow steadily.
- Do not parse Socrata timestamps as UTC; they are `America/New_York` local times.
