import { readFile } from "node:fs/promises";
import path from "node:path";
import type { DatasetManifest, FieldDef } from "./manifest.ts";
import type { RawRow } from "./types.ts";

export const MAX_PAGE_SIZE = 50_000;
const MAX_ATTEMPTS = 4;

export interface SourcePage {
  rows: RawRow[];
  url: string;
}

export interface FetchPageOptions {
  where?: string;
  order: string;
  limit: number;
  offset?: number;
  appToken?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchPage(
  manifest: DatasetManifest,
  options: FetchPageOptions,
): Promise<SourcePage> {
  if (manifest.source.type !== "socrata") {
    throw new Error(`Dataset "${manifest.id}" has no Socrata source.`);
  }
  const limit = Math.min(Math.max(Math.trunc(options.limit), 1), MAX_PAGE_SIZE);
  const params = new URLSearchParams();
  params.set("$select", manifest.source.fields.join(","));
  params.set("$order", options.order);
  params.set("$limit", String(limit));
  if (options.where) params.set("$where", options.where);
  if (options.offset) params.set("$offset", String(options.offset));
  const url = `${manifest.source.endpoint}?${params.toString()}`;

  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.appToken) headers["X-App-Token"] = options.appToken;

  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(180_000),
      });
      if (response.status === 429 || response.status >= 500) {
        throw new Error(`retryable status ${response.status}`);
      }
      if (!response.ok) {
        throw new Error(`${manifest.id} API returned ${response.status}: ${await response.text()}`);
      }
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) throw new Error(`${manifest.id} API did not return an array`);
      return { rows: rows as RawRow[], url };
    } catch (error) {
      lastError = error;
      const nonRetryable =
        error instanceof Error && error.message.startsWith(`${manifest.id} API returned`);
      if (nonRetryable || attempt === MAX_ATTEMPTS) break;
      await sleep(1_000 * 2 ** (attempt - 1));
    }
  }
  throw new Error(
    `${manifest.id} fetch failed after ${MAX_ATTEMPTS} attempts: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

export function escapeSoql(value: string): string {
  return value.replace(/'/g, "''");
}

export function sourcePath(manifest: DatasetManifest, repoRoot: string): string {
  return path.resolve(repoRoot, manifest.source.path ?? manifest.sourceUrl);
}

export async function readRawFile(filePath: string): Promise<RawRow[]> {
  const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
  if (!Array.isArray(parsed)) {
    throw new Error(`${path.basename(filePath)} must contain a JSON array of rows`);
  }
  return parsed as RawRow[];
}

/** Max source date value in a page, truncated to seconds. */
export function maxSourceDate(rows: RawRow[], field: FieldDef): string | null {
  let max: string | null = null;
  for (const row of rows) {
    const value = typeof row[field.source] === "string" ? (row[field.source] as string).trim() : "";
    if (!value) continue;
    const normalized = value.replace(" ", "T").slice(0, 19);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized)) continue;
    if (max === null || normalized > max) max = normalized;
  }
  return max;
}

/** Subtract whole days from a source local timestamp string (no timezone conversion). */
export function shiftSourceDate(value: string | null, lookbackDays: number): string {
  const base = value ? new Date(`${value.slice(0, 19)}Z`) : new Date();
  const shifted = new Date(base.getTime() - lookbackDays * 86_400_000);
  return shifted.toISOString().slice(0, 19);
}
