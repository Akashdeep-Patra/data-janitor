import { readFile, writeFile } from "node:fs/promises";
import {
  DuckDBInstance,
  type DuckDBConnection,
} from "@duckdb/node-api";
import type { DatasetManifest, FieldDef } from "./manifest.ts";

export interface TransformResult {
  acceptedNdjson: string;
  rejectedNdjson: string;
  rowsExtracted: number;
  rowsAccepted: number;
  rowsRejected: number;
  duplicatesRemoved: number;
  repairs: Record<string, number>;
  rejectionReasons: Record<string, number>;
  acceptedSample: unknown[];
  rejectedSample: unknown[];
  /** Max source date seen in the input, as YYYY-MM-DDTHH:MM:SS local source time. */
  maxDate: string | null;
}

export interface CleanFileOutput {
  batchId: string;
  outDir: string;
  format?: "json" | "ndjson" | "csv" | "parquet";
  /** Keep only rows whose date field is at or after this local source timestamp. */
  since?: string;
}

function lit(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function q(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

function hasConstraint(f: FieldDef): boolean {
  return Boolean(
    f.format || f.pattern || (f.allowed && f.allowed.length > 0) || f.min !== undefined ||
      f.max !== undefined || f.notBefore,
  );
}

function baseExpr(f: FieldDef, tz: string): string {
  const raw = q(f.source);
  if (f.type === "text") {
    const norm = `norm_text(${raw})`;
    if (f.case === "upper") return `upper(${norm})`;
    if (f.case === "lower") return `lower(${norm})`;
    if (f.case === "title") {
      return `nullif(array_to_string(list_transform(string_split(lower(coalesce(${norm}, '')), ' '), lambda w: upper(substr(w, 1, 1)) || substr(w, 2)), ' '), '')`;
    }
    return norm;
  }
  if (f.type === "integer") return `try_cast(trim(coalesce(${raw}, '')) AS BIGINT)`;
  if (f.type === "number") return `try_cast(norm_text(${raw}) AS DOUBLE)`;
  if (f.type === "boolean") return `try_cast(trim(coalesce(${raw}, '')) AS BOOLEAN)`;
  return `timezone(${lit(tz)}, try_cast(trim(coalesce(${raw}, '')) AS TIMESTAMP))`;
}

function finalExpr(f: FieldDef): string {
  const base = `base_${f.target}`;
  if (f.type === "text" && f.format === "zip5") {
    const raw = `coalesce(raw_${f.target}, '')`;
    return `CASE WHEN regexp_matches(${raw}, '^[0-9]{5}(-[0-9]{4})?$') THEN substr(${raw}, 1, 5) WHEN regexp_matches(${raw}, '^[0-9]{9}$') THEN substr(${raw}, 1, 5) END`;
  }
  let value = base;
  if (f.type === "text" && f.valueMap) {
    const arms = Object.entries(f.valueMap)
      .map(([from, to]) => `WHEN ${lit(from)} THEN ${lit(to)}`)
      .join(" ");
    if (arms) value = `CASE ${base} ${arms} ELSE ${base} END`;
  }
  if (f.type === "text" && f.allowed && f.allowed.length > 0) {
    value = `CASE WHEN ${value} IN (${f.allowed.map(lit).join(", ")}) THEN ${value} END`;
  }
  if (f.type === "text" && f.pattern) {
    value = `CASE WHEN regexp_matches(coalesce(${value}, ''), ${lit(f.pattern)}) THEN ${value} END`;
  }
  if ((f.type === "number" || f.type === "integer") && (f.min !== undefined || f.max !== undefined)) {
    value = `CASE WHEN ${base} BETWEEN ${f.min ?? "-1e308"} AND ${f.max ?? "1e308"} THEN ${base} END`;
  }
  if (f.type === "timestamp" && f.notBefore) {
    value = `CASE WHEN ${base} IS NOT NULL AND base_${f.notBefore} IS NOT NULL AND ${base} < base_${f.notBefore} THEN NULL ELSE ${base} END`;
  }
  return value;
}

function setupSql(tz: string): string {
  return `
SET TimeZone = 'UTC';

CREATE OR REPLACE TEMP MACRO norm_text(v) AS
  CASE
    WHEN v IS NULL THEN NULL
    WHEN trim(v) = '' THEN NULL
    WHEN regexp_matches(trim(v), '^(n/?a|null|none|unknown|unspecified|-|#|not applicable)$', 'i') THEN NULL
    ELSE trim(regexp_replace(v, '[[:space:]]+', ' ', 'g'))
  END;

CREATE OR REPLACE TEMP MACRO local_day(ts) AS
  strftime(timezone(${lit(tz)}, ts), '%Y-%m-%d');
`;
}

function prepSql(manifest: DatasetManifest): string {
  const cols = manifest.fields.flatMap((f) => [
    `nullif(trim(coalesce(${q(f.source)}, '')), '') AS raw_${f.target}`,
    `${baseExpr(f, manifest.timezone)} AS base_${f.target}`,
  ]);
  return `CREATE OR REPLACE TEMP TABLE prep AS SELECT _row, ${cols.join(", ")} FROM raw;`;
}

function checkedSql(manifest: DatasetManifest): string {
  const cols = manifest.fields.flatMap((f) => [
    `raw_${f.target}`,
    `base_${f.target}`,
    `${finalExpr(f)} AS ${q(f.target)}`,
  ]);
  const reasons = manifest.fields
    .filter((f) => f.key || f.date || f.required)
    .map((f) => {
      const kind = f.key || f.date ? "invalid" : "missing";
      return `CASE WHEN ${q(f.target)} IS NULL THEN '${kind}_${f.target}' END`;
    });
  return `
CREATE OR REPLACE TEMP TABLE checked AS SELECT _row, ${cols.join(", ")} FROM prep;
CREATE OR REPLACE TEMP TABLE assessed AS
SELECT *, list_filter([${reasons.join(", ")}], lambda x: x IS NOT NULL) AS reasons
FROM checked;
CREATE OR REPLACE TEMP TABLE valid AS SELECT * FROM assessed WHERE len(reasons) = 0;
CREATE OR REPLACE TEMP TABLE accepted AS
SELECT * EXCLUDE (rn) FROM (
  SELECT *, row_number() OVER (
    PARTITION BY ${q(manifest.fields.find((f) => f.key)!.target)}
    ORDER BY _row DESC
  ) AS rn
  FROM valid
) WHERE rn = 1;
`;
}

function statsSql(manifest: DatasetManifest): string {
  const repairs = manifest.fields
    .filter(hasConstraint)
    .map(
      (f) =>
        `(SELECT count(*) FROM assessed WHERE base_${f.target} IS NOT NULL AND ${q(f.target)} IS NULL)::BIGINT AS repair_${f.target}`,
    );
  const dateField = manifest.fields.find((f) => f.date);
  const maxDate = dateField
    ? `(SELECT strftime(max(try_cast(trim(coalesce(${q(dateField.source)}, '')) AS TIMESTAMP)), '%Y-%m-%dT%H:%M:%S') FROM raw) AS max_date`
    : `NULL::VARCHAR AS max_date`;
  return `
SELECT
  (SELECT count(*) FROM raw)::BIGINT AS rows_extracted,
  (SELECT count(*) FROM accepted)::BIGINT AS rows_accepted,
  (SELECT count(*) FROM assessed WHERE len(reasons) > 0)::BIGINT AS rows_rejected,
  (SELECT count(*) FROM valid)::BIGINT AS valid_rows,
  ${maxDate}
  ${repairs.length > 0 ? ", " + repairs.join(", ") : ""}
`;
}

function sinceFilter(manifest: DatasetManifest, since: string | undefined, parquet: boolean): string {
  if (!since) return "";
  const dateField = manifest.fields.find((f) => f.date);
  if (!dateField) throw new Error(`Dataset "${manifest.id}" has no date field for an incremental filter.`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(since)) {
    throw new Error("Incremental filter date must look like YYYY-MM-DDTHH:MM:SS.");
  }
  const col = q(dateField.source);
  const expr = parquet ? `trim(CAST(${col} AS VARCHAR))` : `trim(coalesce(${col}, ''))`;
  return `WHERE try_cast(${expr} AS TIMESTAMP) >= TIMESTAMP ${lit(since)}`;
}

function acceptedDocSql(manifest: DatasetManifest): string {
  const key = manifest.fields.find((f) => f.key)!;
  const date = manifest.fields.find((f) => f.date);
  const occurred = date ? q(date.target) : "CAST(now() AS TIMESTAMPTZ)";
  const fields = manifest.fields.map((f) => `${f.target} := ${q(f.target)}`);
  return `
SELECT to_json(struct_pack(
  record_key := CAST(${q(key.target)} AS VARCHAR),
  occurred_at := ${occurred},
  day := local_day(${occurred}),
  ${fields.join(", ")}
))::VARCHAR AS doc
FROM accepted
`;
}

function rejectedDocSql(manifest: DatasetManifest): string {
  const key = manifest.fields.find((f) => f.key)!;
  const payload = manifest.source.fields
    .map((field) => `${lit(field)}, r.${q(field)}`)
    .join(", ");
  return `
SELECT to_json(struct_pack(
  record_key := nullif(trim(coalesce(r.${q(key.source)}, '')), ''),
  reasons := p.reasons,
  payload := json_object(${payload})
))::VARCHAR AS doc
FROM assessed p
JOIN raw r ON r._row = p._row
WHERE len(p.reasons) > 0
`;
}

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
    return new TransformEngine(instance, conn);
  }

  async cleanFile(
    manifest: DatasetManifest,
    rawPath: string,
    output: CleanFileOutput,
  ): Promise<TransformResult> {
    const lowerPath = rawPath.toLowerCase();
    let format: "json" | "ndjson" | "csv" | "parquet" =
      output.format ?? (lowerPath.endsWith(".csv") ? "csv" : lowerPath.endsWith(".parquet") ? "parquet" : "json");
    if (format === "json") {
      const head = (await readFile(rawPath, "utf8")).trimStart();
      if (!head.startsWith("[")) format = "ndjson";
    }
    await this.conn.run(setupSql(manifest.timezone));
    const filter = sinceFilter(manifest, output.since, format === "parquet");
    if (format === "csv") {
      await this.conn.run(`
        CREATE OR REPLACE TEMP TABLE raw AS
        SELECT row_number() OVER () AS _row, *
        FROM read_csv(${lit(rawPath)}, header = true, all_varchar = true)
        ${filter};
      `);
    } else if (format === "parquet") {
      const cols = manifest.source.fields.map((field) => `CAST(${q(field)} AS VARCHAR) AS ${q(field)}`);
      await this.conn.run(`
        CREATE OR REPLACE TEMP TABLE raw AS
        SELECT row_number() OVER () AS _row, ${cols.join(", ")}
        FROM read_parquet(${lit(rawPath)})
        ${filter};
      `);
    } else {
      const columns =
        "{" +
        manifest.source.fields.map((field) => `${lit(field)}: 'VARCHAR'`).join(", ") +
        "}";
      const duckFormat = format === "ndjson" ? "newline_delimited" : "array";
      await this.conn.run(`
        CREATE OR REPLACE TEMP TABLE raw AS
        SELECT row_number() OVER () AS _row, *
        FROM read_json(${lit(rawPath)}, columns=${columns}, format='${duckFormat}')
        ${filter};
      `);
    }
    await this.conn.run(prepSql(manifest));
    await this.conn.run(checkedSql(manifest));

    const statsRow = (
      await this.conn.runAndReadAll(statsSql(manifest))
    ).getRowObjectsJS()[0] as Record<string, unknown>;
    const reasonRows = (
      await this.conn.runAndReadAll(`
        SELECT reason, count(*)::BIGINT AS n
        FROM assessed, unnest(reasons) AS t(reason)
        GROUP BY reason ORDER BY n DESC, reason
      `)
    ).getRowObjectsJS();

    const acceptedRows = (await this.conn.runAndReadAll(acceptedDocSql(manifest))).getRowObjectsJS();
    const rejectedRows = (await this.conn.runAndReadAll(rejectedDocSql(manifest))).getRowObjectsJS();

    const acceptedLines = acceptedRows.map((row) => String(row.doc));
    const rejectedLines = rejectedRows.map((row) => String(row.doc));

    const acceptedNdjson = `${output.outDir}/${output.batchId}-accepted.ndjson`;
    const rejectedNdjson = `${output.outDir}/${output.batchId}-rejected.ndjson`;
    await writeFile(acceptedNdjson, acceptedLines.length > 0 ? `${acceptedLines.join("\n")}\n` : "", "utf8");
    await writeFile(rejectedNdjson, rejectedLines.length > 0 ? `${rejectedLines.join("\n")}\n` : "", "utf8");

    const rejectionReasons: Record<string, number> = {};
    for (const row of reasonRows) rejectionReasons[String(row.reason)] = asNumber(row.n);

    const repairs: Record<string, number> = {};
    for (const f of manifest.fields.filter(hasConstraint)) {
      repairs[f.target] = asNumber(statsRow[`repair_${f.target}`]);
    }

    const rowsAccepted = asNumber(statsRow.rows_accepted);
    const validRows = asNumber(statsRow.valid_rows);
    return {
      acceptedNdjson,
      rejectedNdjson,
      rowsExtracted: asNumber(statsRow.rows_extracted),
      rowsAccepted,
      rowsRejected: asNumber(statsRow.rows_rejected),
      duplicatesRemoved: validRows - rowsAccepted,
      repairs,
      rejectionReasons,
      acceptedSample: acceptedLines.slice(0, 2).map((line) => JSON.parse(line)),
      rejectedSample: rejectedLines.slice(0, 3).map((line) => JSON.parse(line)),
      maxDate: statsRow.max_date ? String(statsRow.max_date) : null,
    };
  }

  close(): void {
    this.conn.disconnectSync();
    this.instance.closeSync();
  }
}
