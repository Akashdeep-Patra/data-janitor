import { Hono } from "hono";
import type { Pool } from "pg";
import { createPool, type HyperdriveBinding } from "./db";

export interface Env {
  HYPERDRIVE?: HyperdriveBinding;
  DATABASE_URL?: string;
  ALLOWED_ORIGIN?: string;
  DEFAULT_DATASET?: string;
}

interface DatasetManifest {
  id: string;
  title?: string;
  description?: string;
  sourceUrl?: string;
  dimensions: string[];
  dashboard?: {
    headline?: string;
    lede?: string;
    sourceNote?: string;
    kpis?: { dimension: string; label: string; hint: string }[];
    bar?: { dimension: string; label: string; title: string };
    ranking?: { dimension: string; label: string; title: string; itemLabel: string; limit: number };
  };
}

interface DatasetRow {
  id: string;
  title: string;
  manifest: DatasetManifest;
}

interface RunRow {
  batch_id: string;
  dataset_id: string;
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

const DATASET_ID = /^[a-z0-9][a-z0-9-]*$/;

async function resolveDataset(
  pool: Pool,
  c: { req: { query: (name: string) => string | undefined }; env: Env },
): Promise<DatasetRow | null> {
  const id = (c.req.query("dataset") ?? c.env.DEFAULT_DATASET ?? "nyc311").trim();
  if (!DATASET_ID.test(id)) return null;
  const result = await pool.query<DatasetRow>(
    "SELECT id, title, manifest FROM meta.datasets WHERE id = $1",
    [id],
  );
  return result.rows[0] ?? null;
}

function mapRun(row: RunRow) {
  return {
    batchId: row.batch_id,
    datasetId: row.dataset_id,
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

async function latestRun(pool: Pool, datasetId: string) {
  const result = await pool.query<RunRow>(
    `
    SELECT batch_id, dataset_id, source, mode, status, started_at, finished_at,
           rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes
    FROM meta.pipeline_runs
    WHERE dataset_id = $1
    ORDER BY started_at DESC
    LIMIT 1
    `,
    [datasetId],
  );
  return result.rows.length > 0 ? mapRun(result.rows[0]) : null;
}

async function dimensionValues(pool: Pool, datasetId: string, dimension: string, limit: number) {
  const result = await pool.query<{ value: string; requests: number }>(
    `
    SELECT value, record_count::int AS requests
    FROM gold.dimension_counts
    WHERE dataset_id = $1 AND dimension = $2
    ORDER BY record_count DESC, value
    LIMIT $3
    `,
    [datasetId, dimension, limit],
  );
  return result.rows;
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

app.get("/api/datasets", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const result = await pool.query<{
      id: string;
      title: string;
      description: string | null;
      source_url: string | null;
      updated_at: string;
    }>(
      `
      SELECT id, title,
             manifest->>'description' AS description,
             manifest->>'sourceUrl' AS source_url,
             updated_at
      FROM meta.datasets
      ORDER BY id
      `,
    );
    c.header("Cache-Control", "public, max-age=60");
    return c.json(
      result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        sourceUrl: row.source_url,
        updatedAt: row.updated_at,
      })),
    );
  } catch (error) {
    console.error("datasets failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

app.get("/api/overview", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    const result = await pool.query<{
      total_requests: string;
      first_day: string | null;
      last_day: string | null;
    }>(
      `
      SELECT COALESCE(sum(record_count), 0)::bigint AS total_requests,
             to_char(min(day), 'YYYY-MM-DD') AS first_day,
             to_char(max(day), 'YYYY-MM-DD') AS last_day
      FROM gold.daily_counts
      WHERE dataset_id = $1
      `,
      [dataset.id],
    );
    const dims = await pool.query<{ dimension: string; values: number }>(
      `
      SELECT dimension, count(*)::int AS values
      FROM gold.dimension_counts
      WHERE dataset_id = $1
      GROUP BY dimension
      `,
      [dataset.id],
    );
    const row = result.rows[0];
    const dimensions: Record<string, number> = {};
    for (const item of dims.rows) dimensions[item.dimension] = item.values;
    const run = await latestRun(pool, dataset.id);
    c.header("Cache-Control", "public, max-age=60");
    return c.json({
      dataset: {
        id: dataset.id,
        title: dataset.title,
        description: dataset.manifest.description ?? "",
        sourceUrl: dataset.manifest.sourceUrl ?? "",
        dimensions: dataset.manifest.dimensions ?? [],
        dashboard: dataset.manifest.dashboard ?? null,
      },
      totalRequests: Number(row?.total_requests ?? 0),
      firstRequestAt: row?.first_day ?? null,
      lastRequestAt: row?.last_day ?? null,
      dimensions,
      agencies: dimensions.agency ?? 0,
      problems: dimensions.problem ?? 0,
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
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    const result = await pool.query<{ day: string; requests: number }>(
      `
      SELECT to_char(day, 'YYYY-MM-DD') AS day, record_count::int AS requests
      FROM gold.daily_counts
      WHERE dataset_id = $1 AND day >= current_date - $2::int
      ORDER BY day
      `,
      [dataset.id, days],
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

app.get("/api/dimension", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  const name = (c.req.query("name") ?? "").trim();
  const rawLimit = Number.parseInt(c.req.query("limit") ?? "10", 10);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 10, 1), 100);
  try {
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    if (!name || !(dataset.manifest.dimensions ?? []).includes(name)) {
      return c.json({ error: "unknown_dimension" }, 400);
    }
    const rows = await dimensionValues(pool, dataset.id, name, limit);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(rows);
  } catch (error) {
    console.error("dimension failed", error);
    return c.json({ error: "query_failed" }, 500);
  } finally {
    await pool.end().catch(() => undefined);
  }
});

// Compatibility aliases for the original NYC dashboard.
app.get("/api/boroughs", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    const dimension = dataset.manifest.dimensions.includes("borough") ? "borough" : dataset.manifest.dashboard?.bar?.dimension;
    if (!dimension) return c.json([]);
    const rows = await dimensionValues(pool, dataset.id, dimension, 20);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(rows.map((r) => ({ borough: r.value, requests: r.requests })));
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
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    const dimension = dataset.manifest.dimensions.includes("problem") ? "problem" : dataset.manifest.dashboard?.ranking?.dimension;
    if (!dimension) return c.json([]);
    const rows = await dimensionValues(pool, dataset.id, dimension, limit);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(rows.map((r) => ({ problem: r.value, requests: r.requests })));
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
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    const result = await pool.query<RunRow>(
      `
      SELECT batch_id, dataset_id, source, mode, status, started_at, finished_at,
             rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes
      FROM meta.pipeline_runs
      WHERE dataset_id = $1
      ORDER BY started_at DESC
      LIMIT $2
      `,
      [dataset.id, limit],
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
    const dataset = await resolveDataset(pool, c);
    if (!dataset) return c.json({ error: "dataset_not_found" }, 404);
    const run = await latestRun(pool, dataset.id);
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
