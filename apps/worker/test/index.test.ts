import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import pg from "pg";
import app from "../src/index.ts";
import { migrate } from "../../../pipeline/src/migrate.ts";

const dbUrl = process.env.TEST_DATABASE_URL;
const skip = dbUrl ? false : "TEST_DATABASE_URL is not set";
const datasetId = "worker-test";
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

let client: pg.Client;

const manifest = {
  schemaVersion: 1,
  id: datasetId,
  title: "Worker route test",
  description: "Seeded dataset for Worker tests",
  sourceUrl: "https://example.test/data.csv",
  source: { type: "csv", path: "test.csv", fields: ["id", "status"] },
  timezone: "UTC",
  fields: [
    { source: "id", target: "id", type: "text", required: true, key: true },
    { source: "status", target: "status", type: "text", case: "title" },
  ],
  dimensions: ["status"],
  dashboard: {
    headline: "Worker test data",
    lede: "Test",
    sourceNote: "Test",
    kpis: [{ dimension: "status", label: "Statuses", hint: "Distinct" }],
    bar: { dimension: "status", label: "Status", title: "By status" },
    ranking: { dimension: "status", label: "Ranking", title: "Top status", itemLabel: "Status", limit: 5 },
  },
};

const env = {
  DATABASE_URL: dbUrl ?? "",
  ALLOWED_ORIGIN: "https://allowed.test",
  DEFAULT_DATASET: datasetId,
};

async function cleanup() {
  for (const table of ["gold.daily_counts", "gold.dimension_counts", "silver.rejects", "silver.records", "meta.pipeline_runs"]) {
    await client.query(`DELETE FROM ${table} WHERE dataset_id = $1`, [datasetId]);
  }
  await client.query("DELETE FROM meta.ingest_state WHERE source = $1", [datasetId]);
  await client.query("DELETE FROM meta.datasets WHERE id = $1", [datasetId]);
}

before(async () => {
  if (!dbUrl) return;
  await migrate(dbUrl);
  client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  await cleanup();
  await client.query("INSERT INTO meta.datasets (id, title, manifest) VALUES ($1, $2, $3)", [
    datasetId,
    manifest.title,
    JSON.stringify(manifest),
  ]);
  await client.query(
    "INSERT INTO gold.daily_counts (dataset_id, day, record_count) VALUES ($1, '2026-12-01', 3), ($1, '2026-12-02', 2)",
    [datasetId],
  );
  await client.query(
    "INSERT INTO gold.dimension_counts (dataset_id, dimension, value, record_count) VALUES ($1, 'status', 'Open', 4), ($1, 'status', 'Closed', 1)",
    [datasetId],
  );
  await client.query(
    "INSERT INTO silver.rejects (dataset_id, batch_id, record_key, reasons, payload) VALUES ($1, $2, NULL, $3, $4)",
    [datasetId, randomUUID(), ["missing_id"], JSON.stringify({ id: null })],
  );
  await client.query(
    `INSERT INTO meta.pipeline_runs (batch_id, source, status, started_at, finished_at, mode, dataset_id, rows_extracted, rows_accepted, rows_rejected, duplicates_removed, notes)
     VALUES ($1, $2, 'succeeded', now() - interval '1 hour', now() - interval '59 minutes', 'file', $3, 6, 4, 2, 0, $4)`,
    [randomUUID(), datasetId, datasetId, JSON.stringify({ dataset: datasetId })],
  );
  await client.query(
    "INSERT INTO meta.ingest_state (source, backfill_row_id, backfill_done, watermark) VALUES ($1, NULL, true, '2026-12-02T00:00:00')",
    [datasetId],
  );
});

after(async () => {
  if (!dbUrl) return;
  await cleanup();
  await client.end();
});

test("CORS allowlist, preflight and default dataset marking", { skip }, async () => {
  const allowed = await app.request("/api/datasets", { headers: { Origin: "https://allowed.test" } }, env);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), "https://allowed.test");
  const list = (await allowed.json()) as { id: string; isDefault: boolean }[];
  assert.equal(list.find((item) => item.id === datasetId)?.isDefault, true);

  const blocked = await app.request("/api/datasets", { headers: { Origin: "https://evil.test" } }, env);
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);

  const preflight = await app.request(
    "/api/overview",
    { method: "OPTIONS", headers: { Origin: "https://allowed.test" } },
    env,
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://allowed.test");
});

test("overview, daily, dimension and runs return bounded data and clear errors", { skip }, async () => {
  const overview = await app.request("/api/overview", undefined, env);
  assert.equal(overview.status, 200);
  const body = (await overview.json()) as {
    totalRequests: number;
    dimensions: Record<string, number>;
    latestRun: { status: string } | null;
  };
  assert.equal(body.totalRequests, 5);
  assert.equal(body.dimensions.status, 2);
  assert.equal(body.latestRun?.status, "succeeded");

  const missing = await app.request("/api/overview?dataset=no-such-dataset", undefined, env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "dataset_not_found" });

  const invalid = await app.request("/api/overview?dataset=Bad%20ID", undefined, env);
  assert.equal(invalid.status, 404);

  const daily = await app.request("/api/daily?dataset=worker-test&days=9999", undefined, env);
  assert.equal(daily.status, 200);
  const points = (await daily.json()) as { day: string; requests: number }[];
  assert.deepEqual(points.map((p) => p.day), ["2026-12-01", "2026-12-02"]);

  const badDim = await app.request("/api/dimension?dataset=worker-test&name=missing", undefined, env);
  assert.equal(badDim.status, 400);
  assert.deepEqual(await badDim.json(), { error: "unknown_dimension" });

  const dim = await app.request("/api/dimension?dataset=worker-test&name=status&limit=999", undefined, env);
  assert.equal(dim.status, 200);
  const rows = (await dim.json()) as { value: string; requests: number }[];
  assert.equal(rows[0].value, "Open");

  const runs = await app.request("/api/runs?dataset=worker-test&limit=999", undefined, env);
  assert.equal(runs.status, 200);
  assert.equal(((await runs.json()) as unknown[]).length, 1);

  const latest = await app.request("/api/runs/latest?dataset=worker-test", undefined, env);
  assert.equal(latest.status, 200);
  assert.equal(((await latest.json()) as { status: string }).status, "succeeded");
});

test("system and health routes report live state and supported sources", { skip }, async () => {
  const system = await app.request("/api/system", undefined, env);
  assert.equal(system.status, 200);
  const body = (await system.json()) as {
    datasets: { id: string; recordCount: number; state: { backfillDone: boolean } | null }[];
    capabilities: { sources: { id: string }[] };
    totals: { datasets: number };
  };
  const ds = body.datasets.find((item) => item.id === datasetId);
  assert.ok(ds);
  assert.equal(ds.recordCount, 5);
  assert.equal(ds.state?.backfillDone, true);
  const sourceIds = body.capabilities.sources.map((s) => s.id);
  for (const id of ["socrata", "rest", "csv", "json", "parquet"]) assert.ok(sourceIds.includes(id));

  const health = await app.request("/api/health", undefined, env);
  assert.equal(health.status, 200);
  const h = (await health.json()) as { ok: boolean; database: string; failedRuns24h: number };
  assert.equal(h.ok, true);
  assert.equal(h.database, "up");
  assert.equal(h.failedRuns24h, 0);

  const notFound = await app.request("/api/nope", undefined, env);
  assert.equal(notFound.status, 404);
  assert.deepEqual(await notFound.json(), { error: "not_found" });
});

void repoRoot;
void path;
