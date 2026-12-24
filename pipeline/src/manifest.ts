import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRootDefault = fileURLToPath(new URL("../../", import.meta.url));
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DATASET_ID = /^[a-z0-9][a-z0-9-]*$/;

export type FieldType = "text" | "integer" | "number" | "timestamp" | "boolean";

export interface FieldDef {
  source: string;
  target: string;
  type: FieldType;
  required?: boolean;
  key?: boolean;
  date?: boolean;
  case?: "upper" | "title" | "lower";
  format?: "zip5";
  pattern?: string;
  valueMap?: Record<string, string>;
  allowed?: string[];
  min?: number;
  max?: number;
  notBefore?: string;
}

export interface SourceDef {
  type: "socrata" | "csv" | "json";
  /** Socrata API resource endpoint. */
  endpoint?: string;
  /** Local path for csv/json sources. */
  path?: string;
  /** Direct HTTP(S) URL for csv/json sources. */
  url?: string;
  fields: string[];
  cursorField?: string;
  dateField?: string;
}

export interface DashboardDef {
  headline: string;
  lede: string;
  sourceNote: string;
  kpis: { dimension: string; label: string; hint: string }[];
  bar?: { dimension: string; label: string; title: string };
  ranking?: { dimension: string; label: string; title: string; itemLabel: string; limit: number };
}

export interface DatasetManifest {
  schemaVersion?: number;
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  source: SourceDef;
  timezone: string;
  fields: FieldDef[];
  dimensions: string[];
  /** Optional expected total rows; used only to show backfill progress. */
  expectedRecords?: number;
  dashboard: DashboardDef;
}

function fail(message: string): never {
  throw new Error(`Invalid dataset manifest: ${message}`);
}

export function validateManifest(input: unknown): DatasetManifest {
  const m = input as DatasetManifest;
  if (!m || typeof m !== "object") fail("not an object");
  if (m.schemaVersion !== undefined && m.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (!DATASET_ID.test(String(m.id ?? ""))) fail("id must match [a-z0-9-]+");
  for (const key of ["title", "description", "sourceUrl", "timezone"] as const) {
    if (typeof m[key] !== "string" || m[key].trim() === "") fail(`${key} is required`);
  }
  if (!/^(UTC|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+)$/.test(m.timezone)) {
    fail("timezone must be UTC or look like Area/City");
  }
  if (!Array.isArray(m.fields) || m.fields.length === 0) fail("fields must be a non-empty array");
  if (!m.source || !["socrata", "csv", "json"].includes(m.source.type)) {
    fail("source.type must be socrata, csv or json");
  }
  if (!Array.isArray(m.source.fields) || m.source.fields.length === 0) fail("source.fields is required");
  for (const f of m.source.fields) if (typeof f !== "string" || !f) fail("source.fields entries must be strings");
  if (m.source.type === "socrata") {
    if (typeof m.source.endpoint !== "string" || !m.source.endpoint.startsWith("https://")) {
      fail("socrata source.endpoint must be an https URL");
    }
    if (!m.source.cursorField || !m.source.fields.includes(m.source.cursorField)) {
      fail("socrata source.cursorField must be in source.fields");
    }
    if (m.source.dateField && !m.source.fields.includes(m.source.dateField)) {
      fail("socrata source.dateField must be in source.fields");
    }
  } else {
    if (!m.source.path && !(typeof m.source.url === "string" && /^https?:\/\//.test(m.source.url))) {
      fail(`${m.source.type} source needs a path or an http(s) url`);
    }
  }

  const targets = new Set<string>();
  const sources = new Set<string>();
  let keyCount = 0;
  let dateCount = 0;
  for (const f of m.fields) {
    if (!f.source || !m.source.fields.includes(f.source)) fail(`field source "${f.source}" is not in source.fields`);
    if (!IDENT.test(f.target) || ["record_key", "occurred_at", "day"].includes(f.target)) {
      fail(`invalid target "${f.target}"`);
    }
    if (sources.has(f.source)) fail(`duplicate source field "${f.source}"`);
    if (targets.has(f.target)) fail(`duplicate target field "${f.target}"`);
    sources.add(f.source);
    targets.add(f.target);
    if (!["text", "integer", "number", "timestamp", "boolean"].includes(f.type)) {
      fail(`field "${f.target}" has unknown type`);
    }
    if (f.key) keyCount += 1;
    if (f.date) {
      dateCount += 1;
      if (f.type !== "timestamp") fail("date field must be timestamp");
    }
    if (f.case && f.type !== "text") fail(`case only applies to text (${f.target})`);
    if (f.case && !["upper", "title", "lower"].includes(f.case)) fail(`unknown case "${f.case}"`);
    if (f.format && f.type !== "text") fail(`format only applies to text (${f.target})`);
    if (f.format && f.format !== "zip5") fail(`unknown format "${f.format}"`);
    if (f.pattern !== undefined) {
      if (f.type !== "text" || typeof f.pattern !== "string" || f.pattern.length === 0) {
        fail(`pattern must be a non-empty string on a text field (${f.target})`);
      }
      try {
        new RegExp(f.pattern);
      } catch {
        fail(`pattern is not a valid regular expression (${f.target})`);
      }
    }
    if (f.valueMap !== undefined) {
      if (f.type !== "text" || !f.valueMap || typeof f.valueMap !== "object") {
        fail(`valueMap must be an object on a text field (${f.target})`);
      }
      for (const [from, to] of Object.entries(f.valueMap)) {
        if (typeof to !== "string" || from.length === 0) fail(`invalid valueMap entry on ${f.target}`);
      }
    }
    if (f.min !== undefined && !["number", "integer"].includes(f.type)) {
      fail(`min only applies to numeric fields (${f.target})`);
    }
    if (f.max !== undefined && !["number", "integer"].includes(f.type)) {
      fail(`max only applies to numeric fields (${f.target})`);
    }
    if (f.notBefore) {
      if (f.type !== "timestamp") fail(`notBefore only applies to timestamp fields (${f.target})`);
      if (!m.fields.some((other) => other.target === f.notBefore)) {
        fail(`notBefore target not found (${f.target})`);
      }
    }
  }
  if (keyCount !== 1) fail("exactly one field must have key: true");
  if (dateCount > 1) fail("at most one field can have date: true");
  const dateField = m.fields.find((f) => f.date);
  if (m.source.dateField && (!dateField || m.source.dateField !== dateField.source)) {
    fail("source.dateField must match the date field source");
  }

  if (m.expectedRecords !== undefined && (!Number.isFinite(m.expectedRecords) || m.expectedRecords <= 0)) {
    fail("expectedRecords must be a positive number");
  }
  if (!Array.isArray(m.dimensions)) fail("dimensions must be an array");
  for (const dim of m.dimensions) if (!targets.has(dim)) fail(`dimension "${dim}" is not a target field`);
  const d = m.dashboard;
  if (!d) fail("dashboard config is required");
  const checkDim = (dim: string, where: string) => {
    if (!m.dimensions.includes(dim)) fail(`${where} dimension "${dim}" is not in dimensions`);
  };
  for (const k of d.kpis ?? []) checkDim(k.dimension, "kpis");
  if (d.bar) checkDim(d.bar.dimension, "bar");
  if (d.ranking) checkDim(d.ranking.dimension, "ranking");
  return m;
}

export async function loadManifest(idOrPath: string, repoRoot = repoRootDefault): Promise<DatasetManifest> {
  const direct = path.resolve(repoRoot, idOrPath);
  const manifestPath = idOrPath.endsWith(".json") ? direct : path.join(repoRoot, "datasets", `${idOrPath}.json`);
  const parsed: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  return validateManifest(parsed);
}

export async function listManifestIds(repoRoot = repoRootDefault): Promise<string[]> {
  const dir = path.join(repoRoot, "datasets");
  return (await readdir(dir)).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort();
}
