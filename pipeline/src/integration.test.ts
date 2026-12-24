import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { migrate } from "./migrate.ts";
import {
  connect,
  getState,
  loadPage,
  registerDataset,
  resetDataset,
  saveState,
  type DbClient,
} from "./load.ts";
import { loadManifest, validateManifest } from "./manifest.ts";
import { TransformEngine } from "./transform.ts";

const repoRoot = new URL("../../", import.meta.url).pathname;
const dbUrl = process.env.TEST_DATABASE_URL;
const skip = dbUrl ? false : "TEST_DATABASE_URL is not set";

let client: DbClient;
let engine: TransformEngine;
let workDir: string;

before(async () => {
  if (!dbUrl) return;
  await migrate(dbUrl);
  client = await connect(dbUrl);
  engine = await TransformEngine.create();
  workDir = await mkdtemp(path.join(tmpdir(), "janitor-integ-test-"));
});

after(async () => {
  if (!dbUrl) return;
  engine.close();
  await rm(workDir, { recursive: true, force: true });
  await client.end();
});

async function sumGold(datasetId: string): Promise<{ daily: number; dims: Record<string, number> }> {
  const daily = await client.query(
    "SELECT COALESCE(sum(record_count), 0)::bigint AS n FROM gold.daily_counts WHERE dataset_id = $1",
    [datasetId],
  );
  const dims = await client.query<{ dimension: string; n: string }>(
    "SELECT dimension, COALESCE(sum(record_count), 0)::bigint AS n FROM gold.dimension_counts WHERE dataset_id = $1 GROUP BY dimension",
    [datasetId],
  );
  return {
    daily: Number(daily.rows[0]?.n ?? 0),
    dims: Object.fromEntries(dims.rows.map((row) => [row.dimension, Number(row.n)])),
  };
}

test("page load updates gold counts, rejects and checkpoint in one transaction", { skip }, async () => {
  const events = await loadManifest("example-events");
  await resetDataset(client, events.id);
  await registerDataset(client, events);
  const csvPath = path.join(repoRoot, "data", "samples", "events.csv");
  const first = await engine.cleanFile(events, csvPath, { batchId: "integ-1", outDir: workDir, format: "csv" });
  assert.equal(first.rowsAccepted, 4);
  assert.equal(first.rowsRejected, 2);
  assert.equal(first.maxDate, "2026-12-24T20:00:00");

  const loaded = await loadPage(client, {
    manifest: events,
    acceptedNdjson: first.acceptedNdjson,
    rejectedNdjson: first.rejectedNdjson,
    batchId: "11111111-1111-4111-8111-111111111111",
    syncWindowDays: 90,
    nextState: { backfillRowId: null, backfillDone: true, watermark: first.maxDate },
  });
  assert.equal(loaded.addedRows, 4);
  const state = await getState(client, events.id);
  assert.equal(state.backfillDone, true);
  assert.equal(state.watermark, "2026-12-24T20:00:00");

  const gold = await sumGold(events.id);
  assert.equal(gold.daily, 4);
  assert.equal(gold.dims.category, 4);
  assert.equal(gold.dims.venue, 4);
  assert.equal(gold.dims.status, 4);

  const rejectsBefore = Number(
    (await client.query("SELECT count(*)::int AS n FROM silver.rejects WHERE dataset_id = $1", [events.id])).rows[0].n,
  );
  assert.equal(rejectsBefore, 2);

  // Second load of the same file adds no rows and no duplicate rejects.
  const second = await engine.cleanFile(events, csvPath, { batchId: "integ-2", outDir: workDir, format: "csv" });
  const reloaded = await loadPage(client, {
    manifest: events,
    acceptedNdjson: second.acceptedNdjson,
    rejectedNdjson: second.rejectedNdjson,
    batchId: "22222222-2222-4222-8222-222222222222",
    syncWindowDays: 90,
    nextState: { backfillRowId: null, backfillDone: true, watermark: second.maxDate },
  });
  assert.equal(reloaded.addedRows, 0);
  const goldAgain = await sumGold(events.id);
  assert.deepEqual(goldAgain, gold);
  const rejectsAfter = Number(
    (await client.query("SELECT count(*)::int AS n FROM silver.rejects WHERE dataset_id = $1", [events.id])).rows[0].n,
  );
  assert.equal(rejectsAfter, rejectsBefore);
});

test("checkpoint is not saved when the page transaction fails", { skip }, async () => {
  const events = await loadManifest("example-events");
  await saveState(client, events.id, { backfillRowId: "row-before", backfillDone: false, watermark: null });
  const broken = path.join(workDir, "broken.ndjson");
  await writeFile(broken, "not-json\n", "utf8");
  await assert.rejects(
    loadPage(client, {
      manifest: events,
      acceptedNdjson: broken,
      rejectedNdjson: broken,
      batchId: "33333333-3333-4333-8333-333333333333",
      syncWindowDays: 90,
      nextState: { backfillRowId: "row-after", backfillDone: true, watermark: "2026-01-01T00:00:00" },
    }),
  );
  const state = await getState(client, events.id);
  assert.equal(state.backfillRowId, "row-before");
  assert.equal(state.backfillDone, false);
});

test("multi-value dimensions count each token and reset clears the dataset", { skip }, async () => {
  const manifest = validateManifest({
    schemaVersion: 1,
    id: "integ-multi",
    title: "Multi-value test",
    description: "Checks split dimensions",
    sourceUrl: "local",
    source: { type: "json", path: "local.json", fields: ["id", "tags", "created"] },
    timezone: "UTC",
    fields: [
      { source: "id", target: "id", type: "integer", required: true, key: true },
      { source: "created", target: "created_at", type: "timestamp", required: true, date: true },
      { source: "tags", target: "tags", type: "text", case: "upper", split: ";" },
    ],
    dimensions: ["tags"],
    dashboard: {
      headline: "h",
      lede: "l",
      sourceNote: "s",
      kpis: [{ dimension: "tags", label: "Tags", hint: "Split tags" }],
      bars: [{ dimension: "tags", label: "Tags", title: "Rows by tag" }],
    },
  });
  await registerDataset(client, manifest);
  await resetDataset(client, manifest.id);
  const rawPath = path.join(workDir, "multi.json");
  await writeFile(
    rawPath,
    JSON.stringify([
      { id: 1, tags: "noise; street", created: "2020-01-01T00:00:00" },
      { id: 2, tags: "Noise", created: "2020-01-02T00:00:00" },
      { id: 3, tags: "N/A", created: "2020-01-03T00:00:00" },
    ]),
    "utf8",
  );
  const result = await engine.cleanFile(manifest, rawPath, { batchId: "multi", outDir: workDir });
  assert.equal(result.rowsAccepted, 3);
  await loadPage(client, {
    manifest,
    acceptedNdjson: result.acceptedNdjson,
    rejectedNdjson: result.rejectedNdjson,
    batchId: "44444444-4444-4444-8444-444444444444",
    syncWindowDays: 90,
    nextState: { backfillRowId: null, backfillDone: true, watermark: result.maxDate },
  });
  const dims = await client.query<{ value: string; record_count: number }>(
    "SELECT value, record_count FROM gold.dimension_counts WHERE dataset_id = $1 AND dimension = 'tags' ORDER BY value",
    [manifest.id],
  );
  assert.deepEqual(
    dims.rows.map((row) => [row.value, row.record_count]),
    [
      ["NOISE", 2],
      ["STREET", 1],
      ["Unknown", 1],
    ],
  );
  const gold = await sumGold(manifest.id);
  assert.equal(gold.daily, 3);

  await resetDataset(client, manifest.id);
  assert.deepEqual(await sumGold(manifest.id), { daily: 0, dims: {} });
});
