import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import pg from "pg";
import { from as copyFrom } from "pg-copy-streams";
import type { IngestState, RunStats } from "./types.ts";

const { Client } = pg;

export type DbClient = pg.Client;

export async function connect(connectionString: string): Promise<DbClient> {
  const client = new Client({ connectionString });
  await client.connect();
  return client;
}

/**
 * Wrap each NDJSON line as a quoted single-column CSV row so COPY does not
 * interpret backslash escapes inside the JSON document.
 */
function quoteJsonLines(): Transform {
  let rest = "";
  const quote = (line: string) => `"${line.replace(/"/g, '""')}"\n`;
  return new Transform({
    transform(chunk, _encoding, callback) {
      const text = rest + chunk.toString("utf8");
      const lines = text.split("\n");
      rest = lines.pop() ?? "";
      const out = lines.filter((line) => line.length > 0).map(quote).join("");
      callback(null, out);
    },
    flush(callback) {
      if (rest.length > 0) callback(null, quote(rest));
      else callback();
    },
  });
}

async function copyJsonLines(
  client: DbClient,
  table: string,
  filePath: string,
): Promise<void> {
  const copy = client.query(copyFrom(`COPY ${table} (doc) FROM STDIN WITH (FORMAT csv)`));
  await pipeline(createReadStream(filePath), quoteJsonLines(), copy);
}

export interface LoadPageInput {
  acceptedNdjson: string;
  rejectedNdjson: string;
  batchId: string;
  /** Rows newer than this window are kept in silver.service_requests. */
  syncWindowDays: number;
}

export interface LoadPageResult {
  stagedRows: number;
  addedRows: number;
  updatedRows: number;
}

/**
 * One transaction per page:
 *  - stage clean rows, upsert the recent-window rows into silver,
 *  - add counts for newly seen keys to gold (incremental, no double counts),
 *  - append quarantined rows with reasons.
 */
export async function loadPage(
  client: DbClient,
  input: LoadPageInput,
): Promise<LoadPageResult> {
  await client.query("BEGIN");
  try {
    await client.query("CREATE TEMP TABLE _stage (doc jsonb) ON COMMIT DROP");
    await copyJsonLines(client, "_stage", input.acceptedNdjson);
    await client.query(`
      CREATE TEMP TABLE _rows ON COMMIT DROP AS
      SELECT (jsonb_populate_record(NULL::silver.service_requests, doc)).*
      FROM _stage
    `);

    await client.query(`
      INSERT INTO silver.agencies (code, name)
      SELECT agency, max(agency_name)
      FROM _rows
      WHERE agency IS NOT NULL
      GROUP BY agency
      ON CONFLICT (code) DO UPDATE
        SET name = COALESCE(EXCLUDED.name, silver.agencies.name)
    `);
    await client.query(`
      INSERT INTO silver.problems (name)
      SELECT DISTINCT problem FROM _rows
      ON CONFLICT DO NOTHING
    `);

    const gold = await client.query<{ staged_rows: number; added_rows: number }>(
      `
      WITH upserted AS (
        INSERT INTO silver.service_requests
          (unique_key, created_at, closed_at, agency, agency_name, problem,
           descriptor, status, borough, zip, latitude, longitude)
        SELECT unique_key, created_at, closed_at, agency, agency_name, problem,
               descriptor, status, borough, zip, latitude, longitude
        FROM _rows
        WHERE created_at >= now() - ($1::int * interval '1 day')
        ON CONFLICT (unique_key) DO UPDATE SET
          closed_at = EXCLUDED.closed_at,
          descriptor = EXCLUDED.descriptor,
          status = EXCLUDED.status,
          zip = EXCLUDED.zip,
          latitude = EXCLUDED.latitude,
          longitude = EXCLUDED.longitude,
          cleaned_at = now()
        RETURNING (xmax = 0) AS inserted, created_at, agency, problem, borough
      ),
      added AS (
        SELECT created_at, agency, problem, borough FROM upserted WHERE inserted
        UNION ALL
        SELECT created_at, agency, problem, borough FROM _rows
        WHERE created_at < now() - ($1::int * interval '1 day')
      ),
      dt AS (
        INSERT INTO gold.daily_totals (day, request_count)
        SELECT (created_at AT TIME ZONE 'America/New_York')::date, count(*)::int
        FROM added GROUP BY 1
        ON CONFLICT (day) DO UPDATE
          SET request_count = gold.daily_totals.request_count + EXCLUDED.request_count
      ),
      dr AS (
        INSERT INTO gold.daily_requests (day, agency, problem, request_count)
        SELECT (created_at AT TIME ZONE 'America/New_York')::date,
               COALESCE(agency, 'Unknown'), problem, count(*)::int
        FROM added GROUP BY 1, 2, 3
        ON CONFLICT (day, agency, problem) DO UPDATE
          SET request_count = gold.daily_requests.request_count + EXCLUDED.request_count
      ),
      br AS (
        INSERT INTO gold.borough_requests (borough, request_count)
        SELECT COALESCE(borough, 'Unknown'), count(*)::int
        FROM added GROUP BY 1
        ON CONFLICT (borough) DO UPDATE
          SET request_count = gold.borough_requests.request_count + EXCLUDED.request_count
      ),
      pt AS (
        INSERT INTO gold.problem_totals (problem, request_count)
        SELECT problem, count(*)::int
        FROM added GROUP BY 1
        ON CONFLICT (problem) DO UPDATE
          SET request_count = gold.problem_totals.request_count + EXCLUDED.request_count
      )
      SELECT (SELECT count(*)::int FROM _rows) AS staged_rows,
             (SELECT count(*)::int FROM added) AS added_rows
      `,
      [input.syncWindowDays],
    );

    await client.query("CREATE TEMP TABLE _rej (doc jsonb) ON COMMIT DROP");
    await copyJsonLines(client, "_rej", input.rejectedNdjson);
    await client.query(
      `
      INSERT INTO silver.rejected_rows (batch_id, unique_key, reasons, payload)
      SELECT $1,
             doc->'payload'->>'unique_key',
             ARRAY(SELECT jsonb_array_elements_text(doc->'reasons')),
             doc->'payload'
      FROM _rej
      ON CONFLICT DO NOTHING
      `,
      [input.batchId],
    );

    await client.query("COMMIT");

    const stagedRows = Number(gold.rows[0]?.staged_rows ?? 0);
    const addedRows = Number(gold.rows[0]?.added_rows ?? 0);
    return { stagedRows, addedRows, updatedRows: Math.max(stagedRows - addedRows, 0) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function resetAll(client: DbClient, source: string): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(`
      TRUNCATE silver.service_requests, silver.rejected_rows, silver.agencies, silver.problems,
               gold.daily_requests, gold.daily_totals, gold.borough_requests, gold.problem_totals
    `);
    await client.query("DELETE FROM meta.ingest_state WHERE source = $1", [source]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function getState(client: DbClient, source: string): Promise<IngestState> {
  const result = await client.query<{
    backfill_row_id: string | null;
    backfill_done: boolean;
    watermark: string | null;
  }>(
    "SELECT backfill_row_id, backfill_done, watermark FROM meta.ingest_state WHERE source = $1",
    [source],
  );
  const row = result.rows[0];
  return {
    backfillRowId: row?.backfill_row_id ?? null,
    backfillDone: row?.backfill_done ?? false,
    watermark: row?.watermark ?? null,
  };
}

export async function saveState(
  client: DbClient,
  source: string,
  state: IngestState,
): Promise<void> {
  await client.query(
    `
    INSERT INTO meta.ingest_state (source, backfill_row_id, backfill_done, watermark, updated_at)
    VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (source) DO UPDATE SET
      backfill_row_id = EXCLUDED.backfill_row_id,
      backfill_done = EXCLUDED.backfill_done,
      watermark = EXCLUDED.watermark,
      updated_at = now()
    `,
    [source, state.backfillRowId, state.backfillDone, state.watermark],
  );
}

export async function startRun(
  client: DbClient,
  input: { batchId: string; source: string; sourceUrl: string; mode: string },
): Promise<void> {
  await client.query(
    `
    INSERT INTO meta.pipeline_runs
      (batch_id, source, source_url, status, started_at, mode)
    VALUES ($1, $2, $3, 'running', now(), $4)
    `,
    [input.batchId, input.source, input.sourceUrl, input.mode],
  );
}

export interface FinishRunInput {
  batchId: string;
  status: "succeeded" | "failed";
  stats: RunStats;
  notes: Record<string, unknown>;
}

export async function finishRun(client: DbClient, input: FinishRunInput): Promise<void> {
  await client.query(
    `
    UPDATE meta.pipeline_runs SET
      status = $2,
      finished_at = now(),
      rows_extracted = $3,
      rows_accepted = $4,
      rows_rejected = $5,
      duplicates_removed = $6,
      notes = $7
    WHERE batch_id = $1
    `,
    [
      input.batchId,
      input.status,
      input.stats.rowsExtracted,
      input.stats.rowsAccepted,
      input.stats.rowsRejected,
      input.stats.duplicatesRemoved,
      JSON.stringify(input.notes),
    ],
  );
}

export function emptyStats(): RunStats {
  return {
    pages: 0,
    rowsExtracted: 0,
    rowsAccepted: 0,
    rowsRejected: 0,
    duplicatesRemoved: 0,
    addedRows: 0,
    rejectionReasons: {},
    repairs: { invalidClosedAt: 0, invalidZip: 0, invalidCoords: 0 },
  };
}

export function accumulateStats(
  stats: RunStats,
  page: {
    rowsExtracted: number;
    rowsAccepted: number;
    rowsRejected: number;
    duplicatesRemoved: number;
    repairs: { invalidClosedAt: number; invalidZip: number; invalidCoords: number };
    rejectionReasons: Record<string, number>;
  },
  addedRows: number,
): void {
  stats.pages += 1;
  stats.rowsExtracted += page.rowsExtracted;
  stats.rowsAccepted += page.rowsAccepted;
  stats.rowsRejected += page.rowsRejected;
  stats.duplicatesRemoved += page.duplicatesRemoved;
  stats.addedRows += addedRows;
  stats.repairs.invalidClosedAt += page.repairs.invalidClosedAt;
  stats.repairs.invalidZip += page.repairs.invalidZip;
  stats.repairs.invalidCoords += page.repairs.invalidCoords;
  for (const [reason, count] of Object.entries(page.rejectionReasons)) {
    stats.rejectionReasons[reason] = (stats.rejectionReasons[reason] ?? 0) + count;
  }
}
