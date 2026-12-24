# Reflection

## What worked
- ICM folders give a clear path from goal to reflection; lessons live in the repo.
- Measuring CPU vs wall time showed the language was not the bottleneck, which made TypeScript + DuckDB SQL
  an evidence-based choice instead of a preference.
- Saving the ingest checkpoint inside the page transaction made counts, rejects, and cursors commit together.
  A re-fetched page older than the 90-day silver window can no longer add gold counts twice.
- Storing gold aggregates instead of full history kept Neon small on the free plan.
- Hyperdrive with a short-lived `pg` pool per request fixed local hangs and matches the production path.
- The manifest model now covers Socrata, paginated REST, CSV, JSON/NDJSON, and Parquet, plus multi-value
  dimensions and multi-panel dashboards. Chicago 311 joined with no code change.
- A read-only Neon role (`janitor_ro`) plus the Hyperdrive direct connection limits the Worker to SELECT.
- CI with a Postgres service runs database integration tests, Worker route tests, and a local load test on
  every PR without touching production.
- A scheduled health check closes the loop with GitHub issue alerts for API failures and failed runs.
- Browser checks caught real UI issues: chart animation during full-page screenshots, a daily chart window
  that selected the wrong dates, and a cramped runs table.

## Improvements done after the first rollout
- Finished the second real dataset (Chicago 311), verified fields, and ran a bounded live load.
- Added Parquet and paginated REST source adapters and dated incremental mode for file sources.
- Added multi-value `split` dimensions and `bars`/`rankings` arrays in manifests.
- Added database integration tests, Worker route tests, web tests, and a duplicate-agency-name regression test.
- Added a metrics health workflow, health script, and failed-run alerting.
- Dropped the legacy NYC tables with migration `0003_drop_legacy.sql`.
- Refreshed architecture and operations docs and refreshed screenshots.

## Remaining limits
- Custom domain and Cloudflare zone cache rules need a domain in the Cloudflare account. The account has no
  zone, so `ALLOWED_ORIGIN` stays on the Pages origin and cache headers are best-effort.
- Derived columns and nested data are still outside the flat manifest model.
- Neon Free compute is small; test runs over the public network are slow compared with local Postgres in CI.

## Lessons learned
- Verify a load-test script after writing it: the first version incremented the shared request index after
  `await`, causing duplicate hits and miscounted totals. Increment before awaiting.
- Give Hyperdrive the direct Neon string, not the pooled one; use `wrangler.local.toml` for local dev
  because local Hyperdrive emulation rejects remote databases.
- New records arrive in `:id` order, so the 90-day silver window fills late in the backfill even while gold
  aggregates grow steadily.
- Do not parse Socrata timestamps as UTC; use the manifest timezone.
- A background shell process can stop without writing a failed run row. Resume from the saved cursor and mark
  dead rows clearly instead of trusting the run status alone.
- A test hook that fails after opening a database client can leave the test process alive. Close clients in a
  `finally` or keep `before` hooks simple.
- Put Node-only test files outside the Worker/web `src` folders so the Cloudflare and DOM TypeScript configs
  stay strict.
