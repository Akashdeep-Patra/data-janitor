import { Hono } from "hono";
import type { Pool } from "pg";
import { createPool, type HyperdriveBinding } from "./db";

export interface Env {
  /** Hyperdrive binding (production path). */
  HYPERDRIVE?: HyperdriveBinding;
  /** Local fallback connection string. */
  DATABASE_URL?: string;
  ALLOWED_ORIGIN?: string;
}

interface OverviewRow {
  total_requests: string;
  first_day: string | null;
  last_day: string | null;
  agencies: number;
  problems: number;
}

interface RunRow {
  batch_id: string;
  source: string;
  mode: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  rows_extracted: number;
  rows_accepted: number;
  rows_rejected: number;
  duplicates_removed: number;
  notes: string | null;
}

const app = new Hono<{ Bindings: Env }>();

// CORS allowlist + simple preflight handling.
app.use("/api/*", async (c, next) => {
  const allowed = (c.env.ALLOWED_ORIGIN ?? "*")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const origin = c.req.header("Origin");
  if (allowed.includes("*")) {
    c.header("Access-Control-Allow-Origin", "*");
  } else if (origin && allowed.includes(origin)) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
  }
  if (c.req.method === "OPTIONS") {
    c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type");
    return c.body(null, 204);
  }
  await next();
});

function db(c: { env: Env }): Pool | null {
  return createPool(c.env.HYPERDRIVE, c.env.DATABASE_URL);
}

app.get("/api/health", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ ok: false, database: "not_configured" }, 503);
  try {
    await pool.query("SELECT 1");
    return c.json({ ok: true, database: "up" });
  } catch (error) {
    console.error("health check failed", error);
    return c.json({ ok: false, database: "down" }, 503);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

function mapRun(row: RunRow) {
  return {
    batchId: row.batch_id,
    source: row.source,
    mode: row.mode,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    rowsExtracted: row.rows_extracted,
    rowsAccepted: row.rows_accepted,
    rowsRejected: row.rows_rejected,
    duplicatesRemoved: row.duplicates_removed,
    notes: row.notes,
  };
}

async function latestRun(pool: Pool) {
  const result = await pool.query<RunRow>(`
    SELECT batch_id, source, mode, status, started_at, finished_at,
           rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes
    FROM meta.pipeline_runs
    ORDER BY started_at DESC
    LIMIT 1
  `);
  return result.rows.length > 0 ? mapRun(result.rows[0]) : null;
}

app.get("/api/overview", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const result = await pool.query<OverviewRow>(`
      SELECT
        (SELECT COALESCE(sum(request_count), 0)::bigint FROM gold.daily_totals) AS total_requests,
        (SELECT to_char(min(day), 'YYYY-MM-DD') FROM gold.daily_totals) AS first_day,
        (SELECT to_char(max(day), 'YYYY-MM-DD') FROM gold.daily_totals) AS last_day,
        (SELECT count(*)::int FROM silver.agencies) AS agencies,
        (SELECT count(*)::int FROM silver.problems) AS problems
    `);
    const row = result.rows[0];
    const run = await latestRun(pool);
    c.header("Cache-Control", "public, max-age=60");
    return c.json({
      totalRequests: Number(row?.total_requests ?? 0),
      firstRequestAt: row?.first_day ?? null,
      lastRequestAt: row?.last_day ?? null,
      agencies: row?.agencies ?? 0,
      problems: row?.problems ?? 0,
      latestRun: run,
    });
  } catch (error) {
    console.error("overview failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.get("/api/daily", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  const rawDays = Number.parseInt(c.req.query("days") ?? "30", 10);
  const days = Math.min(Math.max(Number.isFinite(rawDays) ? rawDays : 30, 1), 365);
  try {
    const result = await pool.query<{ day: string; requests: number }>(
      `
      SELECT to_char(day, 'YYYY-MM-DD') AS day, request_count::int AS requests
      FROM gold.daily_totals
      WHERE day >= current_date - $1::int
      ORDER BY day
      `,
      [days],
    );
    c.header("Cache-Control", "public, max-age=60");
    return c.json(result.rows);
  } catch (error) {
    console.error("daily failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.get("/api/boroughs", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const result = await pool.query<{ borough: string; requests: number }>(`
      SELECT borough, request_count::int AS requests
      FROM gold.borough_requests
      ORDER BY request_count DESC
    `);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(result.rows);
  } catch (error) {
    console.error("boroughs failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.get("/api/top-problems", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  const rawLimit = Number.parseInt(c.req.query("limit") ?? "10", 10);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 10, 1), 50);
  try {
    const result = await pool.query<{ problem: string; requests: number }>(
      `
      SELECT problem, request_count::int AS requests
      FROM gold.problem_totals
      ORDER BY request_count DESC, problem
      LIMIT $1
      `,
      [limit],
    );
    c.header("Cache-Control", "public, max-age=60");
    return c.json(result.rows);
  } catch (error) {
    console.error("top-problems failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.get("/api/runs", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  const rawLimit = Number.parseInt(c.req.query("limit") ?? "10", 10);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 10, 1), 50);
  try {
    const result = await pool.query<RunRow>(
      `
      SELECT batch_id, source, mode, status, started_at, finished_at,
             rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes
      FROM meta.pipeline_runs
      ORDER BY started_at DESC
      LIMIT $1
      `,
      [limit],
    );
    c.header("Cache-Control", "public, max-age=60");
    return c.json(result.rows.map(mapRun));
  } catch (error) {
    console.error("runs failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.get("/api/runs/latest", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const run = await latestRun(pool);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(run);
  } catch (error) {
    console.error("runs/latest failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((error, c) => {
  console.error("unhandled error", error);
  return c.json({ error: "internal_error" }, 500);
});

export default app;
