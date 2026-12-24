import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRootDefault = fileURLToPath(new URL("../../", import.meta.url));
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DATASET_ID = /^[a-z0-9][a-z0-9-]*$/;

export type FieldType = "text" | "integer" | "number" | "timestamp";

export interface FieldDef {
  source: string;
  target: string;
  type: FieldType;
  required?: boolean;
  key?: boolean;
  date?: boolean;
  case?: "upper" | "title";
  format?: "zip5";
  allowed?: string[];
  min?: number;
  max?: number;
  notBefore?: string;
}

export interface SourceDef {
  type: "socrata" | "csv";
  endpoint?: string;
  path?: string;
  fields: string[];
  cursorField?: string;
  dateField?: string;
}

export interface DashboardDef {
  headline: string;
  lede: string;
  sourceNote: string;
  kpis: { dimension: string; label: string; hint: string }[];
  bar: { dimension: string; label: string; title: string };
  ranking: { dimension: string; label: string; title: string; itemLabel: string; limit: number };
}

export interface DatasetManifest {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  source: SourceDef;
  timezone: string;
  fields: FieldDef[];
  dimensions: string[];
  dashboard: DashboardDef;
}

function fail(message: string): never {
  throw new Error(`Invalid dataset manifest: ${message}`);
}

export function validateManifest(input: unknown): DatasetManifest {
  const m = input as DatasetManifest;
  if (!m || typeof m !== "object") fail("not an object");
  if (!DATASET_ID.test(String(m.id ?? ""))) fail("id must match [a-z0-9-]+");
  for (const key of ["title", "description", "sourceUrl", "timezone"] as const) {
    if (typeof m[key] !== "string" || m[key].trim() === "") fail(`${key} is required`);
  }
  if (!/^(UTC|[A-Za-z_]+(?:\/[A-Za-z_+-]+)+)$/.test(m.timezone)) fail("timezone must be UTC or look like Area/City");
  if (!Array.isArray(m.fields) || m.fields.length === 0) fail("fields must be a non-empty array");
  if (!m.source || !["socrata", "csv"].includes(m.source.type)) fail("source.type must be socrata or csv");
  if (!Array.isArray(m.source.fields) || m.source.fields.length === 0) fail("source.fields is required");
  for (const f of m.source.fields) if (typeof f !== "string" || !f) fail("source.fields entries must be strings");
  if (m.source.type === "socrata") {
    if (typeof m.source.endpoint !== "string" || !m.source.endpoint.startsWith("https://")) fail("socrata source.endpoint must be an https URL");
    if (!m.source.cursorField || !m.source.fields.includes(m.source.cursorField)) fail("socrata source.cursorField must be in source.fields");
    if (!m.source.dateField) fail("socrata source.dateField is required");
  }

  const targets = new Set<string>();
  const sources = new Set<string>();
  let keyCount = 0;
  let dateCount = 0;
  for (const f of m.fields) {
    if (!f.source || !m.source.fields.includes(f.source)) fail(`field source "${f.source}" is not in source.fields`);
    if (!IDENT.test(f.target) || ["record_key", "occurred_at", "day"].includes(f.target)) fail(`invalid target "${f.target}"`);
    if (sources.has(f.source)) fail(`duplicate source field "${f.source}"`);
    if (targets.has(f.target)) fail(`duplicate target field "${f.target}"`);
    sources.add(f.source);
    targets.add(f.target);
    if (!["text", "integer", "number", "timestamp"].includes(f.type)) fail(`field "${f.target}" has unknown type`);
    if (f.key) keyCount += 1;
    if (f.date) {
      dateCount += 1;
      if (f.type !== "timestamp") fail("date field must be timestamp");
    }
    if (f.case && f.type !== "text") fail(`case only applies to text (${f.target})`);
    if (f.format && f.type !== "text") fail(`format only applies to text (${f.target})`);
    if (f.min !== undefined && !["number", "integer"].includes(f.type)) fail(`min only applies to numeric fields (${f.target})`);
    if (f.max !== undefined && !["number", "integer"].includes(f.type)) fail(`max only applies to numeric fields (${f.target})`);
    if (f.notBefore && !m.fields.some((other) => other.target === f.notBefore)) fail(`notBefore target not found (${f.target})`);
  }
  if (keyCount !== 1) fail("exactly one field must have key: true");
  if (dateCount !== 1) fail("exactly one field must have date: true");
  const dateSource = m.fields.find((f) => f.date)!.source;
  if (m.source.dateField && m.source.dateField !== dateSource) fail("source.dateField must match the date field source");

  if (!Array.isArray(m.dimensions) || m.dimensions.length === 0) fail("dimensions must be a non-empty array");
  for (const dim of m.dimensions) if (!targets.has(dim)) fail(`dimension "${dim}" is not a target field`);
  const d = m.dashboard;
  if (!d) fail("dashboard config is required");
  const checkDim = (dim: string, where: string) => {
    if (!m.dimensions.includes(dim)) fail(`${where} dimension "${dim}" is not in dimensions`);
  };
  for (const k of d.kpis ?? []) checkDim(k.dimension, "kpis");
  checkDim(d.bar.dimension, "bar");
  checkDim(d.ranking.dimension, "ranking");
  return m;
}

export async function loadManifest(idOrPath: string, repoRoot = repoRootDefault): Promise<DatasetManifest> {
  const direct = path.resolve(repoRoot, idOrPath);
  const manifestPath = idOrPath.endsWith(".json") ? direct : path.join(repoRoot, "datasets", `${idOrPath}.json`);
  const parsed: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
  const manifest = validateManifest(parsed);
  if (idOrPath.endsWith(".json") && manifest.id && direct.endsWith(".json")) {
    // The file name is free-form; the id inside the manifest is the dataset key.
  }
  return manifest;
}

export async function listManifestIds(repoRoot = repoRootDefault): Promise<string[]> {
  const dir = path.join(repoRoot, "datasets");
  return (await readdir(dir)).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, "")).sort();
}
