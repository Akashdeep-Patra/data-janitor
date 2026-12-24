import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { fetchRestPage } from "./extract.ts";
import { loadManifest, validateManifest } from "./manifest.ts";
import { TransformEngine } from "./transform.ts";

const repoRoot = new URL("../../", import.meta.url).pathname;
const nyc = await loadManifest("nyc311");

let engine: TransformEngine;
let workDir: string;

before(async () => {
  engine = await TransformEngine.create();
  workDir = await mkdtemp(path.join(tmpdir(), "janitor-sources-test-"));
});

after(async () => {
  engine.close();
  await rm(workDir, { recursive: true, force: true });
});

test("duplicate agency names with different keys are both accepted", async () => {
  const base = {
    created_date: "2026-01-15T10:00:00.000",
    closed_date: "2026-01-16T10:00:00.000",
    agency: "DOT",
    agency_name: "Department of Transportation",
    complaint_type: "Street Condition",
    status: "Open",
    borough: "Brooklyn",
    incident_zip: "11201",
    latitude: "40.7",
    longitude: "-73.9",
  };
  const rows = [
    { ":id": "row-1", unique_key: "2001", ...base },
    { ":id": "row-2", unique_key: "2002", ...base },
  ];
  const rawPath = path.join(workDir, "dup-agency.json");
  await writeFile(rawPath, JSON.stringify(rows), "utf8");
  const result = await engine.cleanFile(nyc, rawPath, { batchId: "dup-agency", outDir: workDir });
  assert.equal(result.rowsExtracted, 2);
  assert.equal(result.rowsAccepted, 2);
  assert.equal(result.rowsRejected, 0);
  const accepted = result.acceptedSample as Record<string, unknown>[];
  assert.equal(accepted.filter((row) => row.agency_name === "Department of Transportation").length, 2);
});

test("parquet source reads the same manifest rules", async () => {
  const parquetPath = path.join(workDir, "events.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  const conn = await instance.connect();
  await conn.run(`
    COPY (
      SELECT * FROM (VALUES
        ('1', '2026-12-20 10:00:00', 'music', 'City Hall', 'Open', 10),
        ('2', '2026-12-21 11:00:00', 'art', 'Library', 'Closed', 5),
        ('3', 'bad-date', 'music', 'City Hall', 'Open', 3)
      ) t(event_id, event_date, category, venue, status, tickets)
    ) TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)
  `);
  conn.disconnectSync();
  instance.closeSync();

  const events = await loadManifest("example-events");
  const parquetManifest = validateManifest({
    ...events,
    id: "parquet-events",
    source: { type: "parquet", path: parquetPath, fields: events.source.fields },
  });
  const result = await engine.cleanFile(parquetManifest, parquetPath, { batchId: "pq", outDir: workDir });
  assert.equal(result.rowsExtracted, 3);
  assert.equal(result.rowsAccepted, 2);
  assert.equal(result.rowsRejected, 1);
  assert.deepEqual(result.rejectionReasons, { invalid_event_at: 1 });
  const accepted = result.acceptedSample as Record<string, unknown>[];
  assert.equal(accepted[0].category, "MUSIC");
  assert.equal(accepted[0].venue, "City Hall");
});

test("rest source paginates with page or offset parameters", async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const page = Number(url.searchParams.get("page") ?? "1");
    const limit = Number(url.searchParams.get("per_page") ?? "2");
    const all = [
      { id: 1, name: "a" },
      { id: 2, name: "b" },
      { id: 3, name: "c" },
    ];
    const start = (page - 1) * limit;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: { items: all.slice(start, start + limit) }, meta: { page } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const manifest = validateManifest({
      schemaVersion: 1,
      id: "rest-test",
      title: "REST test",
      description: "Local REST test",
      sourceUrl: "http://127.0.0.1/items",
      source: {
        type: "rest",
        url: `http://127.0.0.1:${address.port}/items`,
        fields: ["id", "name"],
        params: { fixed: "yes" },
        pagination: { style: "page", param: "page", limitParam: "per_page", pageSize: 2, start: 1, rowsPath: "data.items" },
      },
      timezone: "UTC",
      fields: [
        { source: "id", target: "id", type: "integer", required: true, key: true },
        { source: "name", target: "name", type: "text", required: true },
      ],
      dimensions: [],
      dashboard: { headline: "h", lede: "l", sourceNote: "s", kpis: [] },
    });
    const first = await fetchRestPage(manifest, { pageIndex: 0 });
    const second = await fetchRestPage(manifest, { pageIndex: 1 });
    assert.deepEqual(first.rows.map((row) => row.id), [1, 2]);
    assert.deepEqual(second.rows.map((row) => row.id), [3]);
    assert.match(first.url, /fixed=yes/);
  } finally {
    server.close();
  }
});

test("incremental date filter keeps only recent rows and reports the max date", async () => {
  const events = await loadManifest("example-events");
  const csvPath = path.join(repoRoot, "data", "samples", "events.csv");
  const all = await engine.cleanFile(events, csvPath, { batchId: "all", outDir: workDir, format: "csv" });
  assert.equal(all.rowsExtracted, 6);
  const filtered = await engine.cleanFile(events, csvPath, {
    batchId: "since",
    outDir: workDir,
    format: "csv",
    since: "2026-12-21T00:00:00",
  });
  assert.ok(filtered.rowsExtracted < all.rowsExtracted);
  assert.ok(filtered.maxDate);
  assert.ok(filtered.maxDate! >= "2026-12-21T00:00:00");
});

test("manifest validation covers rest, parquet, split dimensions and panel arrays", async () => {
  const events = structuredClone(await loadManifest("example-events"));
  const valid = validateManifest({
    ...events,
    fields: events.fields.map((f) => (f.target === "venue" ? { ...f, split: ";" } : f)),
    dashboard: {
      ...events.dashboard,
      bars: [
        { dimension: "venue", label: "Places", title: "Events by venue" },
        { dimension: "category", label: "Categories", title: "Events by category" },
      ],
      rankings: [{ dimension: "category", label: "Ranking", title: "Top categories", itemLabel: "Category", limit: 5 }],
    },
  });
  assert.equal(valid.fields.find((f) => f.target === "venue")?.split, ";");

  const badSplit = structuredClone(events);
  badSplit.fields[0] = { ...badSplit.fields[0], type: "integer", split: ";" };
  assert.throws(() => validateManifest(badSplit), /split only applies to text/);

  const badRest = structuredClone(events);
  badRest.source = { type: "rest", url: "not-a-url", fields: ["event_id"] };
  assert.throws(() => validateManifest(badRest), /rest source.url/);

  const badPageSize = structuredClone(events);
  badPageSize.source = {
    type: "rest",
    url: "https://example.test/items",
    fields: ["event_id"],
    pagination: { pageSize: 0 },
  };
  assert.throws(() => validateManifest(badPageSize), /pagination.pageSize/);

  const badPanel = structuredClone(events);
  badPanel.dashboard.bars = [{ dimension: "missing", label: "x", title: "y" }];
  assert.throws(() => validateManifest(badPanel), /bars dimension/);
});
