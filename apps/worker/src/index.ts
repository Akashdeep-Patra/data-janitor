import { Hono } from "hono";
import type { Pool } from "pg";
import { createPool, type HyperdriveBinding } from "./db";

export interface Env {
  HYPERDRIVE?: HyperdriveBinding;
  DATABASE_URL?: string;
  ALLOWED_ORIGIN?: string;
  DEFAULT_DATASET?: string;
}

interface ManifestField {
  source: string;
  target: string;
  type: string;
  required?: boolean;
  key?: boolean;
  date?: boolean;
  case?: string;
  format?: string;
  pattern?: string;
  valueMap?: Record<string, string>;
  allowed?: string[];
  min?: number;
  max?: number;
  notBefore?: string;
  split?: string;
}

interface DatasetManifest {
  id: string;
  title?: string;
  description?: string;
  sourceUrl?: string;
  timezone?: string;
  source?: {
    type?: string;
    endpoint?: string;
    path?: string;
    url?: string;
    fields?: string[];
    cursorField?: string;
    dateField?: string;
    pagination?: { style?: string; pageSize?: number; rowsPath?: string };
  };
  fields?: ManifestField[];
  dimensions: string[];
  expectedRecords?: number;
  dashboard?: {
    headline?: string;
    lede?: string;
    sourceNote?: string;
    kpis?: { dimension: string; label: string; hint: string }[];
    bar?: { dimension: string; label: string; title: string };
    ranking?: { dimension: string; label: string; title: string; itemLabel: string; limit: number };
    bars?: { dimension: string; label: string; title: string }[];
    rankings?: { dimension: string; label: string; title: string; itemLabel: string; limit: number }[];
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
  let id = (c.req.query("dataset") ?? c.env.DEFAULT_DATASET ?? "").trim();
  if (!id) {
    // No dataset configured: fall back to the first registered dataset.
    const first = await pool.query<{ id: string }>("SELECT id FROM meta.datasets ORDER BY id LIMIT 1");
    id = first.rows[0]?.id ?? "";
  }
  if (!id || !DATASET_ID.test(id)) return null;
  const result = await pool.query<DatasetRow>(
    "SELECT id, title, manifest FROM meta.datasets WHERE id = $1",
    [id],
  );
  return result.rows[0] ?? null;
}

function mapRun(row: RunRow) {
  let details: Record<string, unknown> | null = null;
  if (row.notes) {
    try {
      const parsed: unknown = JSON.parse(row.notes);
      if (parsed && typeof parsed === "object") details = parsed as Record<string, unknown>;
    } catch {
      // notes were plain text
    }
  }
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
    details,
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
    const runInfo = await pool.query<{
      latest_run_at: string | null;
      failed_runs_24h: number;
      running_runs: number;
    }>(
      `SELECT max(started_at) AS latest_run_at,
              count(*) FILTER (WHERE status = 'failed' AND started_at > now() - interval '24 hours')::int AS failed_runs_24h,
              count(*) FILTER (WHERE status = 'running')::int AS running_runs
       FROM meta.pipeline_runs`,
    );
    const info = runInfo.rows[0];
    const stale = info?.latest_run_at ? Date.now() - new Date(info.latest_run_at).getTime() > 48 * 3600 * 1000 : false;
    return c.json({
      ok: true,
      database: "up",
      latestRunAt: info?.latest_run_at ?? null,
      failedRuns24h: info?.failed_runs_24h ?? 0,
      runningRuns: info?.running_runs ?? 0,
      stale,
    });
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
    const defaultId = (c.env.DEFAULT_DATASET ?? result.rows[0]?.id ?? "").trim();
    c.header("Cache-Control", "public, max-age=60");
    return c.json(
      result.rows.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
        sourceUrl: row.source_url,
        updatedAt: row.updated_at,
        isDefault: row.id === defaultId,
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
      FROM (
        SELECT day, record_count
        FROM gold.daily_counts
        WHERE dataset_id = $1
        ORDER BY day DESC
        LIMIT $2
      ) recent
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

function fieldRules(f: ManifestField): string[] {
  const rules: string[] = [];
  if (f.key) rules.push("primary key");
  if (f.date) rules.push("event date");
  if (f.required && !f.key && !f.date) rules.push("required");
  if (f.case) rules.push(`case ${f.case}`);
  if (f.format) rules.push(`format ${f.format}`);
  if (f.pattern) rules.push("regex pattern");
  if (f.valueMap) rules.push("value map");
  if (f.allowed && f.allowed.length > 0) rules.push(`allowed values (${f.allowed.length})`);
  if (f.min !== undefined || f.max !== undefined) rules.push(`range ${f.min ?? "…"} to ${f.max ?? "…"}`);
  if (f.notBefore) rules.push(`not before ${f.notBefore}`);
  if (f.split) rules.push(`multi-value split on "${f.split}"`);
  return rules;
}

app.get("/api/system", async (c) => {
  const pool = db(c);
  if (!pool) return c.json({ error: "DATABASE_URL is not configured" }, 503);
  try {
    const datasetRows = await pool.query<{ id: string; title: string; manifest: DatasetManifest; updated_at: string }>(
      "SELECT id, title, manifest, updated_at FROM meta.datasets ORDER BY id",
    );
    const recordsRes = await pool.query<{ dataset_id: string; records: string }>(
      "SELECT dataset_id, COALESCE(sum(record_count), 0)::bigint AS records FROM gold.daily_counts GROUP BY dataset_id",
    );
    const recentRes = await pool.query<{ dataset_id: string; rows: number }>(
      "SELECT dataset_id, count(*)::int AS rows FROM silver.records GROUP BY dataset_id",
    );
    const rejectsRes = await pool.query<{ dataset_id: string; rejects: number }>(
      "SELECT dataset_id, count(*)::int AS rejects FROM silver.rejects GROUP BY dataset_id",
    );
    const reasonsRes = await pool.query<{ dataset_id: string; reason: string; n: number }>(
      "SELECT dataset_id, reason, count(*)::int AS n FROM silver.rejects, unnest(reasons) AS reason GROUP BY 1, 2 ORDER BY n DESC",
    );
    const statesRes = await pool.query<{
      source: string;
      backfill_row_id: string | null;
      backfill_done: boolean;
      watermark: string | null;
      updated_at: string;
    }>("SELECT source, backfill_row_id, backfill_done, watermark, updated_at FROM meta.ingest_state");
    const dimsRes = await pool.query<{ dataset_id: string; dimension: string; values: number }>(
      "SELECT dataset_id, dimension, count(*)::int AS values FROM gold.dimension_counts GROUP BY 1, 2",
    );
    const latestRes = await pool.query<RunRow>(
      `SELECT DISTINCT ON (dataset_id) batch_id, dataset_id, source, mode, status, started_at, finished_at,
              rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes
       FROM meta.pipeline_runs
       ORDER BY dataset_id, started_at DESC`,
    );
    const runCountsRes = await pool.query<{ dataset_id: string; runs: number }>(
      "SELECT dataset_id, count(*)::int AS runs FROM meta.pipeline_runs GROUP BY dataset_id",
    );
    const recentRunsRes = await pool.query<RunRow>(
      `SELECT batch_id, dataset_id, source, mode, status, started_at, finished_at,
              rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes
       FROM meta.pipeline_runs
       ORDER BY started_at DESC
       LIMIT 15`,
    );
    const toMap = <T extends { dataset_id?: string; source?: string }>(rows: T[], key: "dataset_id" | "source") =>
      new Map(rows.map((row) => [String(row[key] ?? ""), row]));
    const recordsMap = new Map(recordsRes.rows.map((r) => [r.dataset_id, Number(r.records)]));
    const recentMap = new Map(recentRes.rows.map((r) => [r.dataset_id, Number(r.rows)]));
    const rejectsMap = new Map(rejectsRes.rows.map((r) => [r.dataset_id, Number(r.rejects)]));
    const runCountMap = new Map(runCountsRes.rows.map((r) => [r.dataset_id, Number(r.runs)]));
    const dimMap = new Map(dimsRes.rows.map((r) => [`${r.dataset_id}:${r.dimension}`, Number(r.values)]));
    const latestMap = new Map(latestRes.rows.map((r) => [r.dataset_id, r]));
    const stateMap = new Map(statesRes.rows.map((r) => [r.source, r]));
    void toMap;
    const reasonMap = new Map<string, { reason: string; count: number }[]>();
    for (const row of reasonsRes.rows) {
      const list = reasonMap.get(row.dataset_id) ?? [];
      list.push({ reason: row.reason, count: Number(row.n) });
      reasonMap.set(row.dataset_id, list);
    }

    const datasets = datasetRows.rows.map((row) => {
      const m = row.manifest;
      const expected =
        typeof m.expectedRecords === "number" && m.expectedRecords > 0 ? m.expectedRecords : null;
      const recordCount = recordsMap.get(row.id) ?? 0;
      const st = stateMap.get(row.id);
      const latestRow = latestMap.get(row.id);
      return {
        id: row.id,
        title: row.title,
        description: m.description ?? "",
        sourceUrl: m.sourceUrl ?? "",
        sourceType: m.source?.type ?? "unknown",
        timezone: m.timezone ?? "UTC",
        updatedAt: row.updated_at,
        dimensions: (m.dimensions ?? []).map((name) => ({
          name,
          values: dimMap.get(`${row.id}:${name}`) ?? 0,
        })),
        fields: (m.fields ?? []).map((f) => ({
          target: f.target,
          source: f.source,
          type: f.type,
          rules: fieldRules(f),
        })),
        expectedRecords: expected,
        progressPct: expected ? Math.min(100, Math.round((recordCount / expected) * 1000) / 10) : null,
        recordCount,
        recentRows: recentMap.get(row.id) ?? 0,
        rejects: rejectsMap.get(row.id) ?? 0,
        rejectReasons: reasonMap.get(row.id) ?? [],
        runs: runCountMap.get(row.id) ?? 0,
        state: st
          ? {
              backfillDone: st.backfill_done,
              cursor: st.backfill_row_id,
              watermark: st.watermark,
              updatedAt: st.updated_at,
            }
          : null,
        latestRun: latestRow ? mapRun(latestRow) : null,
      };
    });
    const totalRecords = datasets.reduce((sum, d) => sum + d.recordCount, 0);
    const totalRejects = datasets.reduce((sum, d) => sum + d.rejects, 0);
    const totalRuns = datasets.reduce((sum, d) => sum + d.runs, 0);
    c.header("Cache-Control", "public, max-age=60");
    return c.json({
      generatedAt: new Date().toISOString(),
      totals: { datasets: datasets.length, records: totalRecords, rejects: totalRejects, runs: totalRuns },
      capabilities: {
        sources: [
          { id: "socrata", label: "Socrata open-data API", detail: "Paged resumable backfill and date-watermark incremental sync" },
          { id: "rest", label: "Paginated REST JSON", detail: "Page or offset pagination, fixed params, dot-path rows; dated incremental sync" },
          { id: "csv", label: "CSV path or URL", detail: "Manifest path or HTTP(S) URL; dated incremental filter or full refresh" },
          { id: "json", label: "JSON / NDJSON path or URL", detail: "Array or newline-delimited JSON; dated incremental filter or full refresh" },
          { id: "parquet", label: "Parquet path or URL", detail: "Columnar file read by DuckDB; dated incremental filter or full refresh" },
        ],
        fieldTypes: ["text", "integer", "number", "timestamp", "boolean"],
        rules: [
          "required fields",
          "key deduplication",
          "optional event date",
          "placeholder nulling",
          "case upper / lower / title",
          "format zip5",
          "regex pattern",
          "value map",
          "allowed values",
          "min / max range",
          "not before another timestamp",
          "multi-value dimensions (split)",
        ],
        flow: [
          "A manifest describes the source, fields, rules, dimensions, and dashboard",
          "The pipeline fetches pages or files",
          "DuckDB cleans rows, repairs risky values, and rejects bad rows",
          "One Neon transaction per page stores records, rejects, counts, and checkpoint",
          "The Cloudflare Worker API serves dataset-aware reads",
          "The Pages dashboard renders panels from the manifest",
        ],
        storage:
          "Neon Postgres: recent-window records, rejects, full-history daily and dimension counts, run log, ingest checkpoint",
      },
      datasets,
      recentRuns: recentRunsRes.rows.map(mapRun),
    });
  } catch (error) {
    console.error("system failed", error);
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
