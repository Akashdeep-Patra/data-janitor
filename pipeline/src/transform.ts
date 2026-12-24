import { writeFile } from "node:fs/promises";
import {
  DuckDBInstance,
  type DuckDBConnection,
} from "@duckdb/node-api";

export interface TransformResult {
  acceptedNdjson: string;
  rejectedNdjson: string;
  rowsExtracted: number;
  rowsAccepted: number;
  rowsRejected: number;
  duplicatesRemoved: number;
  repairs: { invalidClosedAt: number; invalidZip: number; invalidCoords: number };
  rejectionReasons: Record<string, number>;
  acceptedSample: unknown[];
  rejectedSample: unknown[];
}

const RAW_COLUMNS: Record<string, string> = {
  ":id": "VARCHAR",
  unique_key: "VARCHAR",
  created_date: "VARCHAR",
  closed_date: "VARCHAR",
  agency: "VARCHAR",
  agency_name: "VARCHAR",
  complaint_type: "VARCHAR",
  descriptor: "VARCHAR",
  status: "VARCHAR",
  borough: "VARCHAR",
  incident_zip: "VARCHAR",
  latitude: "VARCHAR",
  longitude: "VARCHAR",
};

function lit(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function columnsLiteral(): string {
  return (
    "{" +
    Object.entries(RAW_COLUMNS)
      .map(([name, type]) => `${lit(name)}: ${lit(type)}`)
      .join(", ") +
    "}"
  );
}

const SETUP_SQL = `
SET TimeZone = 'UTC';

CREATE OR REPLACE TEMP MACRO norm_text(v) AS
  CASE
    WHEN v IS NULL THEN NULL
    WHEN trim(v) = '' THEN NULL
    WHEN regexp_matches(trim(v), '^(n/?a|null|none|unknown|unspecified|-|#|not applicable)$', 'i') THEN NULL
    ELSE trim(regexp_replace(v, '[[:space:]]+', ' ', 'g'))
  END;
`;

/**
 * Cleaning rules, expressed in DuckDB SQL:
 *  - required: numeric unique_key, parseable created_date, complaint_type
 *  - created_date / closed_date are NYC local timestamps -> timestamptz
 *  - placeholders become NULL; text is trimmed and whitespace-collapsed
 *  - invalid ZIP / coordinates / impossible closed_at become NULL (repairs, row kept)
 *  - duplicate unique_key inside one page: last row wins
 */
function prepSql(): string {
  return `
CREATE OR REPLACE TEMP TABLE prep AS
SELECT
  _row,
  nullif(trim(coalesce(unique_key, '')), '') AS unique_key_raw,
  try_cast(nullif(trim(coalesce(unique_key, '')), '') AS BIGINT) AS unique_key,
  nullif(trim(coalesce(created_date, '')), '') AS created_raw,
  timezone('America/New_York', try_cast(nullif(trim(coalesce(created_date, '')), '') AS TIMESTAMP)) AS created_at,
  timezone('America/New_York', try_cast(nullif(trim(coalesce(closed_date, '')), '') AS TIMESTAMP)) AS closed_at_raw,
  upper(norm_text(complaint_type)) AS problem,
  norm_text(descriptor) AS descriptor,
  nullif(
    array_to_string(
      list_transform(
        string_split(lower(coalesce(norm_text(status), '')), ' '),
        lambda w: upper(substr(w, 1, 1)) || substr(w, 2)
      ),
      ' '
    ),
    ''
  ) AS status,
  upper(norm_text(agency)) AS agency,
  norm_text(agency_name) AS agency_name,
  upper(norm_text(borough)) AS borough_raw,
  norm_text(incident_zip) AS zip_raw,
  trim(coalesce(incident_zip, '')) AS incident_zip_trimmed,
  try_cast(nullif(trim(coalesce(latitude, '')), '') AS DOUBLE) AS latitude_raw,
  try_cast(nullif(trim(coalesce(longitude, '')), '') AS DOUBLE) AS longitude_raw,
  norm_text(latitude) AS latitude_text,
  norm_text(longitude) AS longitude_text
FROM raw;

CREATE OR REPLACE TEMP TABLE checked AS
SELECT
  *,
  CASE WHEN borough_raw IN ('BRONX', 'BROOKLYN', 'MANHATTAN', 'QUEENS', 'STATEN ISLAND') THEN borough_raw END AS borough,
  CASE
    WHEN regexp_matches(incident_zip_trimmed, '^[0-9]{5}(-[0-9]{4})?$') THEN substr(incident_zip_trimmed, 1, 5)
    WHEN regexp_matches(incident_zip_trimmed, '^[0-9]{9}$') THEN substr(incident_zip_trimmed, 1, 5)
  END AS zip,
  CASE WHEN latitude_raw BETWEEN 40.4 AND 41.0 THEN latitude_raw END AS latitude,
  CASE WHEN longitude_raw BETWEEN -74.3 AND -73.6 THEN longitude_raw END AS longitude,
  CASE
    WHEN closed_at_raw IS NOT NULL AND created_at IS NOT NULL AND closed_at_raw < created_at THEN NULL
    ELSE closed_at_raw
  END AS closed_at,
  list_filter([
    CASE WHEN unique_key IS NULL THEN 'invalid_unique_key' END,
    CASE WHEN created_at IS NULL THEN 'invalid_created_date' END,
    CASE WHEN problem IS NULL THEN 'missing_complaint_type' END
  ], lambda x: x IS NOT NULL) AS reasons
FROM prep;

CREATE OR REPLACE TEMP TABLE valid AS
SELECT * FROM checked WHERE len(reasons) = 0;

CREATE OR REPLACE TEMP TABLE accepted AS
SELECT * EXCLUDE (rn) FROM (
  SELECT *, row_number() OVER (PARTITION BY unique_key ORDER BY _row DESC) AS rn
  FROM valid
) WHERE rn = 1;
`;
}

const ACCEPTED_DOC_SQL = `
SELECT to_json(struct_pack(
  unique_key := unique_key::VARCHAR,
  created_at := created_at,
  closed_at := closed_at,
  agency := agency,
  agency_name := agency_name,
  problem := problem,
  descriptor := descriptor,
  status := status,
  borough := borough,
  zip := zip,
  latitude := latitude,
  longitude := longitude
))::VARCHAR AS doc
FROM accepted
`;

const REJECTED_DOC_SQL = `
SELECT to_json(struct_pack(
  reasons := p.reasons,
  payload := struct_pack(
    row_id := r.":id",
    unique_key := r.unique_key,
    created_date := r.created_date,
    closed_date := r.closed_date,
    agency := r.agency,
    agency_name := r.agency_name,
    complaint_type := r.complaint_type,
    descriptor := r.descriptor,
    status := r.status,
    borough := r.borough,
    incident_zip := r.incident_zip,
    latitude := r.latitude,
    longitude := r.longitude
  )
))::VARCHAR AS doc
FROM checked p
JOIN raw r ON r._row = p._row
WHERE len(p.reasons) > 0
`;

const STATS_SQL = `
SELECT
  (SELECT count(*) FROM raw)::BIGINT AS rows_extracted,
  (SELECT count(*) FROM accepted)::BIGINT AS rows_accepted,
  (SELECT count(*) FROM checked WHERE len(reasons) > 0)::BIGINT AS rows_rejected,
  (SELECT count(*) FROM valid)::BIGINT AS valid_rows,
  (SELECT count(*) FROM checked WHERE closed_at_raw IS NOT NULL AND created_at IS NOT NULL AND closed_at_raw < created_at)::BIGINT AS repair_closed,
  (SELECT count(*) FROM checked WHERE zip_raw IS NOT NULL AND zip IS NULL)::BIGINT AS repair_zip,
  (SELECT count(*) FROM checked WHERE (latitude_text IS NOT NULL OR longitude_text IS NOT NULL) AND (latitude IS NULL OR longitude IS NULL))::BIGINT AS repair_coords
`;

const REASONS_SQL = `
SELECT reason, count(*)::BIGINT AS n
FROM checked, unnest(reasons) AS t(reason)
GROUP BY reason
ORDER BY n DESC, reason
`;

function asNumber(value: unknown): number {
  return Number(value ?? 0);
}

export class TransformEngine {
  private constructor(
    private readonly instance: DuckDBInstance,
    private readonly conn: DuckDBConnection,
  ) {}

  static async create(): Promise<TransformEngine> {
    const instance = await DuckDBInstance.create(":memory:");
    const conn = await instance.connect();
    await conn.run(SETUP_SQL);
    return new TransformEngine(instance, conn);
  }

  async cleanFile(
    rawPath: string,
    output: { batchId: string; outDir: string; format?: "array" | "newline_delimited" },
  ): Promise<TransformResult> {
    const format = output.format ?? "array";
    await this.conn.run(`
      CREATE OR REPLACE TEMP TABLE raw AS
      SELECT row_number() OVER () AS _row, *
      FROM read_json(${lit(rawPath)}, columns=${columnsLiteral()}, format=${lit(format)});
    `);
    await this.conn.run(prepSql());

    const statsRow = (
      await this.conn.runAndReadAll(STATS_SQL)
    ).getRowObjectsJS()[0] as Record<string, unknown>;
    const reasonRows = (await this.conn.runAndReadAll(REASONS_SQL)).getRowObjectsJS();

    const acceptedRows = (await this.conn.runAndReadAll(ACCEPTED_DOC_SQL)).getRowObjectsJS();
    const rejectedRows = (await this.conn.runAndReadAll(REJECTED_DOC_SQL)).getRowObjectsJS();

    const acceptedLines = acceptedRows.map((row) => String(row.doc));
    const rejectedLines = rejectedRows.map((row) => String(row.doc));

    const acceptedNdjson = `${output.outDir}/${output.batchId}-accepted.ndjson`;
    const rejectedNdjson = `${output.outDir}/${output.batchId}-rejected.ndjson`;
    await writeFile(
      acceptedNdjson,
      acceptedLines.length > 0 ? `${acceptedLines.join("\n")}\n` : "",
      "utf8",
    );
    await writeFile(
      rejectedNdjson,
      rejectedLines.length > 0 ? `${rejectedLines.join("\n")}\n` : "",
      "utf8",
    );

    const rejectionReasons: Record<string, number> = {};
    for (const row of reasonRows) {
      rejectionReasons[String(row.reason)] = asNumber(row.n);
    }

    const rowsAccepted = asNumber(statsRow.rows_accepted);
    const validRows = asNumber(statsRow.valid_rows);
    const rowsExtracted = asNumber(statsRow.rows_extracted);

    return {
      acceptedNdjson,
      rejectedNdjson,
      rowsExtracted,
      rowsAccepted,
      rowsRejected: asNumber(statsRow.rows_rejected),
      duplicatesRemoved: validRows - rowsAccepted,
      repairs: {
        invalidClosedAt: asNumber(statsRow.repair_closed),
        invalidZip: asNumber(statsRow.repair_zip),
        invalidCoords: asNumber(statsRow.repair_coords),
      },
      rejectionReasons,
      acceptedSample: acceptedLines.slice(0, 2).map((line) => JSON.parse(line)),
      rejectedSample: rejectedLines.slice(0, 3).map((line) => JSON.parse(line)),
    };
  }

  close(): void {
    this.conn.disconnectSync();
    this.instance.closeSync();
  }
}
