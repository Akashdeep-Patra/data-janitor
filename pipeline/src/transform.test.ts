import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { TransformEngine } from "./transform.ts";

const repoRoot = new URL("../../", import.meta.url).pathname;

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
  const result = await engine.cleanFile(rawPath, { batchId: "sample", outDir: workDir });
  assert.equal(result.rowsExtracted, 40);
  assert.equal(result.rowsAccepted, 40);
  assert.equal(result.rowsRejected, 0);
  assert.equal(result.duplicatesRemoved, 0);
  assert.deepEqual(result.repairs, { invalidClosedAt: 0, invalidZip: 0, invalidCoords: 0 });
});

function parseDbTimestamp(value: unknown): Date {
  return new Date(
    String(value)
      .replace(" ", "T")
      .replace(/([+-]\d{2})$/, "$1:00"),
  );
}

test("normalizes text, repairs risky fields, rejects bad rows and dedupes keys", async () => {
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
    {
      ":id": "row-4",
      unique_key: "1003",
      created_date: "2026-01-15T10:00:00.000",
      agency: "DOT",
      complaint_type: "   ",
      status: "Open",
    },
    {
      ":id": "row-5",
      unique_key: "abc",
      created_date: "2026-01-15T10:00:00.000",
      complaint_type: "Noise",
    },
    {
      ":id": "row-6",
      unique_key: "1004",
      created_date: "not-a-date",
      complaint_type: "Noise",
    },
  ];
  const rawPath = path.join(workDir, "edge.json");
  await writeFile(rawPath, JSON.stringify(rows), "utf8");

  const result = await engine.cleanFile(rawPath, { batchId: "edge", outDir: workDir });
  assert.equal(result.rowsExtracted, 6);
  assert.equal(result.rowsAccepted, 2);
  assert.equal(result.rowsRejected, 3);
  assert.equal(result.duplicatesRemoved, 1);
  assert.equal(result.repairs.invalidClosedAt, 1);
  assert.equal(result.repairs.invalidZip, 1);
  assert.equal(result.repairs.invalidCoords, 1);
  assert.deepEqual(result.rejectionReasons, {
    invalid_unique_key: 1,
    invalid_created_date: 1,
    missing_complaint_type: 1,
  });

  const accepted = result.acceptedSample as Record<string, unknown>[];
  const first = accepted.find((row) => row.unique_key === "1001");
  assert.ok(first);
  assert.equal(first.agency, "DOT");
  assert.equal(first.agency_name, "Department of Transportation");
  assert.equal(first.problem, "STREET CONDITION");
  // Duplicate key: the later row wins, so closed_at is the valid closure time.
  assert.equal(first.descriptor, "Pothole");
  assert.equal(first.status, "Open");
  assert.equal(first.borough, "BROOKLYN");
  assert.equal(first.zip, "11201");
  // 23:30 New York on Jan 15 is 04:30 UTC on Jan 16.
  const createdAt = parseDbTimestamp(first.created_at);
  assert.equal(createdAt.toISOString(), "2026-01-16T04:30:00.000Z");
  const closedAt = parseDbTimestamp(first.closed_at);
  assert.equal(closedAt.toISOString(), "2026-01-16T06:00:00.000Z");

  const second = accepted.find((row) => row.unique_key === "1002");
  assert.ok(second);
  assert.equal(second.zip, null);
  assert.equal(second.latitude, null);
  assert.equal(second.longitude, -73.9);
  assert.equal(second.borough, "QUEENS");

  const rejected = result.rejectedSample as { reasons: string[]; payload: Record<string, unknown> }[];
  assert.ok(rejected.length >= 1);
  assert.ok(rejected.some((row) => row.reasons.includes("missing_complaint_type")));
  assert.ok(rejected.every((row) => row.payload && typeof row.payload === "object"));
});
