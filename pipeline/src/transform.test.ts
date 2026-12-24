import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { loadManifest, validateManifest } from "./manifest.ts";
import { TransformEngine } from "./transform.ts";

const repoRoot = new URL("../../", import.meta.url).pathname;
const nyc = await loadManifest("nyc311");

let engine: TransformEngine;
let workDir: string;

before(async () => {
  engine = await TransformEngine.create();
  workDir = await mkdtemp(path.join(tmpdir(), "janitor-test-"));
});

after(async () => {
  engine.close();
  await rm(workDir, { recursive: true, force: true });
});

test("sample fixture passes the quality gates", async () => {
  const rawPath = path.join(repoRoot, "data", "samples", "nyc311-sample.json");
  const result = await engine.cleanFile(nyc, rawPath, { batchId: "sample", outDir: workDir });
  assert.equal(result.rowsExtracted, 40);
  assert.equal(result.rowsAccepted, 40);
  assert.equal(result.rowsRejected, 0);
  assert.equal(result.duplicatesRemoved, 0);
  assert.deepEqual(result.repairs, { closed_at: 0, borough: 0, zip: 0, latitude: 0, longitude: 0 });
});

function parseDbTimestamp(value: unknown): Date {
  return new Date(String(value).replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
}

test("manifest rules normalize text, repair risky fields, reject bad rows and dedupe keys", async () => {
  const rows = [
    {
      ":id": "row-1",
      unique_key: "1001",
      created_date: "2026-01-15T23:30:00.000",
      closed_date: "2026-01-15T22:00:00.000",
      agency: " dot ",
      agency_name: "Department of  Transportation",
      complaint_type: "street condition",
      descriptor: "N/A",
      status: "in progress",
      borough: "brooklyn",
      incident_zip: "11201-4321",
      latitude: "40.7",
      longitude: "-73.9",
    },
    {
      ":id": "row-2",
      unique_key: "1001",
      created_date: "2026-01-15T23:30:00.000",
      closed_date: "2026-01-16T01:00:00.000",
      agency: "DOT",
      agency_name: "Department of Transportation",
      complaint_type: "Street Condition",
      descriptor: "Pothole",
      status: "OPEN",
      borough: "BROOKLYN",
      incident_zip: "11201",
      latitude: "40.7",
      longitude: "-73.9",
    },
    {
      ":id": "row-3",
      unique_key: "1002",
      created_date: "2026-01-15T10:00:00.000",
      closed_date: "2026-01-15T11:00:00.000",
      agency: "DOHMH",
      agency_name: "Department of Health",
      complaint_type: "Noise",
      descriptor: "Loud Music",
      status: "Closed",
      borough: "Queens",
      incident_zip: "abc",
      latitude: "99",
      longitude: "-73.9",
    },
    { ":id": "row-4", unique_key: "1003", created_date: "2026-01-15T10:00:00.000", agency: "DOT", complaint_type: "   ", status: "Open" },
    { ":id": "row-5", unique_key: "abc", created_date: "2026-01-15T10:00:00.000", complaint_type: "Noise" },
    { ":id": "row-6", unique_key: "1004", created_date: "not-a-date", complaint_type: "Noise" },
  ];
  const rawPath = path.join(workDir, "edge.json");
  await writeFile(rawPath, JSON.stringify(rows), "utf8");

  const result = await engine.cleanFile(nyc, rawPath, { batchId: "edge", outDir: workDir });
  assert.equal(result.rowsExtracted, 6);
  assert.equal(result.rowsAccepted, 2);
  assert.equal(result.rowsRejected, 3);
  assert.equal(result.duplicatesRemoved, 1);
  assert.equal(result.repairs.closed_at, 1);
  assert.equal(result.repairs.zip, 1);
  assert.equal(result.repairs.latitude, 1);
  assert.deepEqual(result.rejectionReasons, {
    invalid_unique_key: 1,
    invalid_created_at: 1,
    missing_problem: 1,
  });

  const accepted = result.acceptedSample as Record<string, unknown>[];
  const first = accepted.find((row) => row.unique_key === 1001 || row.unique_key === "1001");
  assert.ok(first);
  assert.equal(first.agency, "DOT");
  assert.equal(first.agency_name, "Department of Transportation");
  assert.equal(first.problem, "STREET CONDITION");
  assert.equal(first.descriptor, "Pothole");
  assert.equal(first.status, "Open");
  assert.equal(first.borough, "BROOKLYN");
  assert.equal(first.zip, "11201");
  assert.equal(first.record_key, "1001");
  assert.equal(first.day, "2026-01-15");
  assert.equal(parseDbTimestamp(first.created_at).toISOString(), "2026-01-16T04:30:00.000Z");
  assert.equal(parseDbTimestamp(first.closed_at).toISOString(), "2026-01-16T06:00:00.000Z");

  const second = accepted.find((row) => row.unique_key === 1002 || row.unique_key === "1002");
  assert.ok(second);
  assert.equal(second.zip, null);
  assert.equal(second.latitude, null);
  assert.equal(second.longitude, -73.9);
  assert.equal(second.borough, "QUEENS");

  const rejected = result.rejectedSample as { reasons: string[]; payload: Record<string, unknown> }[];
  assert.ok(rejected.some((row) => row.reasons.includes("missing_problem")));
  assert.ok(rejected.every((row) => row.payload && typeof row.payload === "object"));
});

test("a different dataset shape (CSV events) runs through the same engine", async () => {
  const events = await loadManifest("example-events");
  const csvPath = path.join(repoRoot, "data", "samples", "events.csv");
  const result = await engine.cleanFile(events, csvPath, { batchId: "events", outDir: workDir, format: "csv" });
  assert.equal(result.rowsExtracted, 6);
  assert.equal(result.rowsAccepted, 4);
  assert.equal(result.rowsRejected, 2);
  assert.equal(result.repairs.status, 0);
  assert.deepEqual(result.rejectionReasons, { invalid_event_at: 1, missing_category: 1 });

  const accepted = result.acceptedSample as Record<string, unknown>[];
  const first = accepted.find((row) => row.record_key === "1");
  assert.ok(first);
  assert.equal(first.venue, "City Hall");
  assert.equal(first.category, "MUSIC");
  assert.equal(first.status, "Open");
  assert.equal(first.day, "2026-12-20");
});

test("snapshot dataset with no date, booleans, regex and valueMap loads", async () => {
  const inventory = await loadManifest("example-inventory");
  const csvPath = path.join(repoRoot, "data", "samples", "inventory.csv");
  const result = await engine.cleanFile(inventory, csvPath, { batchId: "inventory", outDir: workDir, format: "csv" });
  assert.equal(result.rowsExtracted, 5);
  assert.equal(result.rowsAccepted, 4);
  assert.equal(result.rowsRejected, 1);
  assert.equal(result.repairs.copies, 1);
  assert.equal(result.repairs.status, 1);
  assert.deepEqual(result.rejectionReasons, { invalid_sku: 1 });
  const accepted = result.acceptedSample as Record<string, unknown>[];
  const first = accepted.find((row) => row.record_key === "AB-001");
  assert.ok(first);
  assert.equal(first.genre, "science fiction");
  assert.equal(first.in_stock, true);
  assert.equal(first.status, "active");
  assert.match(String(first.day), /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(first.occurred_at);
});

test("manifest validation rejects unsafe or incomplete configs", () => {
  assert.throws(() => validateManifest({ id: "Bad ID" }), /Invalid dataset manifest/);
  const broken = structuredClone(nyc);
  broken.fields[0].target = "bad-target";
  assert.throws(() => validateManifest(broken), /invalid target/);
});
