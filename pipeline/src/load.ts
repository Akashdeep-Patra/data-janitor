import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import pg from "pg";
import { from as copyFrom } from "pg-copy-streams";
import type { DatasetManifest } from "./manifest.ts";
import type { IngestState, RunStats } from "./types.ts";

const { Client } = pg;

export type DbClient = pg.Client;

export async function connect(connectionString: string): Promise<DbClient> {
  const client = new Client({ connectionString });
  await client.connect();
  return client;
}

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

async function copyJsonLines(client: DbClient, table: string, filePath: string): Promise<void> {
  const copy = client.query(copyFrom(`COPY ${table} (doc) FROM STDIN WITH (FORMAT csv)`));
  await pipeline(createReadStream(filePath), quoteJsonLines(), copy);
}

function safeName(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error(`Unsafe SQL name: ${value}`);
  return value;
}

export async function registerDataset(client: DbClient, manifest: DatasetManifest): Promise<void> {
  await client.query(
    `
    INSERT INTO meta.datasets (id, title, manifest, updated_at)
    VALUES ($1, $2, $3, now())
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      manifest = EXCLUDED.manifest,
      updated_at = now()
    `,
    [manifest.id, manifest.title, JSON.stringify(manifest)],
  );
}

export interface LoadPageInput {
  manifest: DatasetManifest;
  acceptedNdjson: string;
  rejectedNdjson: string;
  batchId: string;
  syncWindowDays: number;
  /** When set, the ingest checkpoint is saved in the same page transaction. */
  nextState?: IngestState;
}

export interface LoadPageResult {
  stagedRows: number;
  addedRows: number;
  updatedRows: number;
}

/**
 * One transaction per page, generic over the dataset manifest:
 *  - stage clean rows, upsert recent-window rows into silver.records,
 *  - add counts for newly seen keys to gold (daily and per dimension),
 *  - append quarantined rows with reasons.
 */
export async function loadPage(client: DbClient, input: LoadPageInput): Promise<LoadPageResult> {
  const manifest = input.manifest;
  await client.query("BEGIN");
  try {
    await client.query("CREATE TEMP TABLE _stage (doc jsonb) ON COMMIT DROP");
    await copyJsonLines(client, "_stage", input.acceptedNdjson);
    await client.query(`
      CREATE TEMP TABLE _rows ON COMMIT DROP AS
      SELECT doc->>'record_key' AS record_key,
             (doc->>'occurred_at')::timestamptz AS occurred_at,
             (doc->>'day')::date AS day,
             doc - 'record_key' - 'occurred_at' - 'day' AS data
      FROM _stage
    `);

    const dimensionCtes: string[] = [];
    manifest.dimensions.map(safeName);
    const fieldDefs = new Map(manifest.fields.map((field) => [field.target, field]));
    manifest.dimensions.forEach((dim, index) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(dim)) throw new Error(`Unsafe dimension name: ${dim}`);
      const split = fieldDefs.get(dim)?.split;
      if (split) {
        const sep = `'${split.replace(/'/g, "''")}'`;
        dimensionCtes.push(`
        dim_${index} AS (
          INSERT INTO gold.dimension_counts (dataset_id, dimension, value, record_count)
          SELECT $2, '${dim}', v.value, count(*)::int
          FROM added a
          CROSS JOIN LATERAL (
            SELECT DISTINCT trim(token) AS value
            FROM string_to_table(COALESCE(NULLIF(a.data->>'${dim}', ''), 'Unknown'), ${sep}) AS t(token)
            WHERE trim(token) <> ''
          ) v
          GROUP BY 1, 2, 3
          ON CONFLICT (dataset_id, dimension, value) DO UPDATE
            SET record_count = gold.dimension_counts.record_count + EXCLUDED.record_count
          RETURNING 1
        )`);
      } else {
        dimensionCtes.push(`
        dim_${index} AS (
          INSERT INTO gold.dimension_counts (dataset_id, dimension, value, record_count)
          SELECT $2, '${dim}', COALESCE(a.data->>'${dim}', 'Unknown'), count(*)::int
          FROM added a
          GROUP BY 1, 2, 3
          ON CONFLICT (dataset_id, dimension, value) DO UPDATE
            SET record_count = gold.dimension_counts.record_count + EXCLUDED.record_count
          RETURNING 1
        )`);
      }
    });

    const gold = await client.query<{ staged_rows: number; added_rows: number }>(
      `
      WITH upserted AS (
        INSERT INTO silver.records (dataset_id, record_key, occurred_at, data)
        SELECT $2, record_key, occurred_at, data
        FROM _rows
        WHERE occurred_at >= now() - ($1::int * interval '1 day')
        ON CONFLICT (dataset_id, record_key) DO UPDATE SET
          data = EXCLUDED.data,
          cleaned_at = now()
        RETURNING (xmax = 0) AS inserted, occurred_at, data
      ),
      added AS (
        SELECT occurred_at, (occurred_at AT TIME ZONE $3)::date AS day, data
        FROM upserted WHERE inserted
        UNION ALL
        SELECT occurred_at, day, data FROM _rows
        WHERE occurred_at < now() - ($1::int * interval '1 day')
      ),
      dt AS (
        INSERT INTO gold.daily_counts (dataset_id, day, record_count)
        SELECT $2, day, count(*)::int
        FROM added GROUP BY 1, 2
        ON CONFLICT (dataset_id, day) DO UPDATE
          SET record_count = gold.daily_counts.record_count + EXCLUDED.record_count
        RETURNING 1
      )${dimensionCtes.length > 0 ? ",\n" + dimensionCtes.join(",\n") : ""}
      SELECT (SELECT count(*)::int FROM _rows) AS staged_rows,
             (SELECT count(*)::int FROM added) AS added_rows
      `,
      [input.syncWindowDays, manifest.id, manifest.timezone],
    );

    await client.query("CREATE TEMP TABLE _rej (doc jsonb) ON COMMIT DROP");
    await copyJsonLines(client, "_rej", input.rejectedNdjson);
    await client.query(
      `
      INSERT INTO silver.rejects (dataset_id, batch_id, record_key, reasons, payload)
      SELECT $1, $2,
             doc->>'record_key',
             ARRAY(SELECT jsonb_array_elements_text(doc->'reasons')),
             doc->'payload'
      FROM _rej
      ON CONFLICT DO NOTHING
      `,
      [manifest.id, input.batchId],
    );

    if (input.nextState) await saveState(client, manifest.id, input.nextState);

    await client.query("COMMIT");
    const stagedRows = Number(gold.rows[0]?.staged_rows ?? 0);
    const addedRows = Number(gold.rows[0]?.added_rows ?? 0);
    return { stagedRows, addedRows, updatedRows: Math.max(stagedRows - addedRows, 0) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function resetDataset(client: DbClient, datasetId: string): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query("DELETE FROM silver.records WHERE dataset_id = $1", [datasetId]);
    await client.query("DELETE FROM silver.rejects WHERE dataset_id = $1", [datasetId]);
    await client.query("DELETE FROM gold.daily_counts WHERE dataset_id = $1", [datasetId]);
    await client.query("DELETE FROM gold.dimension_counts WHERE dataset_id = $1", [datasetId]);
    await client.query("DELETE FROM meta.ingest_state WHERE source = $1", [datasetId]);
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

export async function saveState(client: DbClient, source: string, state: IngestState): Promise<void> {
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
  input: { batchId: string; datasetId: string; sourceUrl: string; mode: string },
): Promise<void> {
  await client.query(
    `
    INSERT INTO meta.pipeline_runs
      (batch_id, source, source_url, status, started_at, mode, dataset_id)
    VALUES ($1, $2, $3, 'running', now(), $4, $5)
    `,
    [input.batchId, input.datasetId, input.sourceUrl, input.mode, input.datasetId],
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
    repairs: {},
  };
}

export function accumulateStats(
  stats: RunStats,
  page: {
    rowsExtracted: number;
    rowsAccepted: number;
    rowsRejected: number;
    duplicatesRemoved: number;
    repairs: Record<string, number>;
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
  for (const [field, count] of Object.entries(page.repairs)) {
    stats.repairs[field] = (stats.repairs[field] ?? 0) + count;
  }
  for (const [reason, count] of Object.entries(page.rejectionReasons)) {
    stats.rejectionReasons[reason] = (stats.rejectionReasons[reason] ?? 0) + count;
  }
}
