import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  escapeSoql,
  fetchPage,
  fetchRestPage,
  isOnOrAfter,
  maxSourceDate,
  shiftSourceDate,
} from "./extract.ts";
import {
  accumulateStats,
  connect,
  emptyStats,
  finishRun,
  getState,
  loadPage,
  registerDataset,
  resetDataset,
  saveState,
  startRun,
} from "./load.ts";
import { listManifestIds, loadManifest, type DatasetManifest } from "./manifest.ts";
import { TransformEngine } from "./transform.ts";
import type { IngestState, RunStats } from "./types.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

interface Args {
  dataset: string;
  mode: "incremental" | "backfill";
  modeExplicit: boolean;
  file: string | null;
  limit: number | null;
  pageSize: number;
  dryRun: boolean;
  reset: boolean;
  keepRaw: boolean;
  outDir: string;
  lookbackDays: number;
  windowDays: number;
  help: boolean;
}

function positiveInt(value: string | undefined, name: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) throw new Error(`${name} must be a positive number`);
  return Math.trunc(n);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    dataset: process.env.DATASET ?? "",
    mode: "incremental",
    modeExplicit: false,
    file: null,
    limit: null,
    pageSize: 50_000,
    dryRun: false,
    reset: false,
    keepRaw: false,
    outDir: path.join(repoRoot, "data", "raw"),
    lookbackDays: positiveInt(
      process.env.LOOKBACK_DAYS ?? process.env.NYC311_LOOKBACK_DAYS ?? "3",
      "LOOKBACK_DAYS",
    ),
    windowDays: positiveInt(process.env.SYNC_WINDOW_DAYS ?? "90", "SYNC_WINDOW_DAYS"),
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--dataset") args.dataset = argv[++i] ?? "";
    else if (arg === "--file") {
      const input = argv[++i] ?? "";
      const fromRoot = path.resolve(repoRoot, input);
      args.file = path.isAbsolute(input) || existsSync(fromRoot) ? fromRoot : path.resolve(input);
    } else if (arg === "--limit") args.limit = positiveInt(argv[++i], "--limit");
    else if (arg === "--page-size") args.pageSize = Math.min(positiveInt(argv[++i], "--page-size"), 50_000);
    else if (arg === "--lookback-days") args.lookbackDays = positiveInt(argv[++i], "--lookback-days");
    else if (arg === "--window-days") args.windowDays = positiveInt(argv[++i], "--window-days");
    else if (arg === "--out-dir") args.outDir = path.resolve(argv[++i] ?? "");
    else if (arg === "--backfill") {
      args.mode = "backfill";
      args.modeExplicit = true;
    } else if (arg === "--incremental") {
      args.mode = "incremental";
      args.modeExplicit = true;
    }
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--reset") args.reset = true;
    else if (arg === "--keep-raw") args.keepRaw = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

const HELP = `Data Janitor pipeline (dataset-driven, DuckDB transform engine, Neon serving store)

Usage:
  tsx src/cli.ts --dataset <id|manifest.json> --backfill [--limit N] [--dry-run] [--reset]
  tsx src/cli.ts --dataset <id> --incremental
  tsx src/cli.ts --dataset <id> --file <raw.json|csv|parquet> [--dry-run]

Dataset:
  --dataset <id|path>   Dataset manifest id under datasets/<id>.json, or a manifest path.
                        Default: DATASET env var, or the only manifest in datasets/.

Modes:
  --backfill      Socrata/REST: walk the source with pages (resumable).
                  CSV/JSON/Parquet: load the manifest's path or URL once.
  --incremental   Fetch rows since the watermark minus lookback days and upsert.
                  Socrata/REST/CSV/JSON/Parquet with a date field; requires a completed backfill.
  --file <path>   Clean/load a local JSON array, NDJSON, CSV or Parquet file with the dataset rules.

Options:
  --limit <n>           Stop after N rows in this run.
  --page-size <n>       Rows per API page (default 50000, max 50000). REST uses manifest pageSize.
  --lookback-days <n>   Incremental overlap window (default LOOKBACK_DAYS or 3).
  --window-days <n>     Days of detail rows kept in Neon silver (default SYNC_WINDOW_DAYS or 90).
  --dry-run             Transform and print a summary only. Writes nothing to Postgres.
  --reset               Clear this dataset's silver/gold rows and ingest cursor first.
  --keep-raw            Keep raw source files in --out-dir (default: delete after load).
  --out-dir <path>      Temp/raw directory (default data/raw).
  --help                Show this help.

Environment:
  DATABASE_URL          Neon connection string (required unless --dry-run).
  SOURCE_API_TOKEN      Optional Socrata app token (falls back to SODA_APP_TOKEN).
  DATASET               Default dataset id when --dataset is not passed.
`;

async function cleanup(files: string[]): Promise<void> {
  for (const file of files) await rm(file, { force: true }).catch(() => undefined);
}

function printDryRun(result: Awaited<ReturnType<TransformEngine["cleanFile"]>>): void {
  console.log(
    JSON.stringify(
      {
        mode: "dry-run",
        rowsExtracted: result.rowsExtracted,
        rowsAccepted: result.rowsAccepted,
        rowsRejected: result.rowsRejected,
        duplicatesRemoved: result.duplicatesRemoved,
        repairs: result.repairs,
        rejectionReasons: result.rejectionReasons,
        maxDate: result.maxDate,
        sample: result.acceptedSample,
        rejectedSample: result.rejectedSample,
      },
      null,
      2,
    ),
  );
}

function requireSocrata(manifest: DatasetManifest): asserts manifest is DatasetManifest {
  if (manifest.source.type !== "socrata") {
    throw new Error(`Dataset "${manifest.id}" is a ${manifest.source.type} source, not Socrata.`);
  }
}

async function resolveSourceFile(
  manifest: DatasetManifest,
  batchId: string,
  outDir: string,
): Promise<{ filePath: string; temporary: boolean }> {
  if (manifest.source.path) {
    return { filePath: path.resolve(repoRoot, manifest.source.path), temporary: false };
  }
  if (manifest.source.url) {
    const response = await fetch(manifest.source.url, {
      headers: manifest.source.type === "json" ? { Accept: "application/json" } : {},
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) throw new Error(`Source URL returned ${response.status}`);
    const ext = manifest.source.type === "csv" ? "csv" : manifest.source.type === "parquet" ? "parquet" : "json";
    const dest = path.join(outDir, `${batchId}-source.${ext}`);
    await writeFile(dest, Buffer.from(await response.arrayBuffer()));
    return { filePath: dest, temporary: true };
  }
  throw new Error(`Dataset "${manifest.id}" has no source path or url. Use --file <path>.`);
}

function laterWatermark(current: string | null, next: string | null): string | null {
  if (!next) return current;
  if (!current || next > current) return next;
  return current;
}

async function main(): Promise<void> {
  if (existsSync(path.join(repoRoot, ".env"))) process.loadEnvFile(path.join(repoRoot, ".env"));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (!args.dataset) {
    const ids = await listManifestIds(repoRoot);
    if (ids.length === 1) args.dataset = ids[0];
    else {
      throw new Error(
        `Pass --dataset <id> or set DATASET. Available manifests: ${ids.join(", ") || "none"}`,
      );
    }
  }
  const manifest = await loadManifest(args.dataset, repoRoot);
  const keyField = manifest.fields.find((f) => f.key)!;
  const dateField = manifest.fields.find((f) => f.date) ?? null;

  await mkdir(args.outDir, { recursive: true });
  const engine = await TransformEngine.create();
  const batchId = randomUUID();
  const stats: RunStats = emptyStats();
  let client: Awaited<ReturnType<typeof connect>> | null = null;
  let runStarted = false;
  const appToken = process.env.SOURCE_API_TOKEN || process.env.SODA_APP_TOKEN || undefined;
  let temporarySource: string | null = null;
  let sourceFile: string | null = args.file;

  if (!sourceFile && (manifest.source.type === "csv" || manifest.source.type === "json" || manifest.source.type === "parquet")) {
    const source = await resolveSourceFile(manifest, batchId, args.outDir);
    sourceFile = source.filePath;
    if (source.temporary) temporarySource = source.filePath;
  }

  const requireConnectionString = (): string => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or use --dry-run.");
    }
    return connectionString;
  };

  try {
    // ---------- local file mode (and one-shot csv/json/parquet sources) ----------
    if (sourceFile) {
      if (args.dryRun) {
        const result = await engine.cleanFile(manifest, sourceFile, { batchId, outDir: args.outDir });
        printDryRun(result);
        await cleanup([result.acceptedNdjson, result.rejectedNdjson, ...(temporarySource ? [temporarySource] : [])]);
        return;
      }
      const isSocrata = manifest.source.type === "socrata";
      // `--file` loads the whole file unless the caller asks for `--incremental`.
      const fileMode = !isSocrata && !args.modeExplicit && args.mode === "incremental" ? "backfill" : args.mode;
      if (!isSocrata && fileMode === "incremental" && !dateField) {
        throw new Error("Incremental mode needs a date field in the manifest.");
      }
      client = await connect(requireConnectionString());
      await registerDataset(client, manifest);
      if (args.reset) await resetDataset(client, manifest.id);
      const runMode = isSocrata ? "file" : fileMode;
      let state: IngestState = { backfillRowId: null, backfillDone: false, watermark: null };
      let since: string | undefined;
      if (!isSocrata) {
        state = await getState(client, manifest.id);
        if (fileMode === "incremental") {
          if (!state.backfillDone) {
            throw new Error("Backfill has not completed yet. Run with --backfill first, or use --reset --backfill.");
          }
          since = shiftSourceDate(state.watermark, args.lookbackDays);
        }
      }
      await startRun(client, {
        batchId,
        datasetId: manifest.id,
        sourceUrl: manifest.sourceUrl,
        mode: runMode,
      });
      runStarted = true;
      const result = await engine.cleanFile(manifest, sourceFile, { batchId, outDir: args.outDir, since });
      const nextState = isSocrata
        ? undefined
        : {
            backfillRowId: null,
            backfillDone: true,
            watermark: laterWatermark(state.watermark, result.maxDate),
          };
      const loaded = await loadPage(client, {
        manifest,
        acceptedNdjson: result.acceptedNdjson,
        rejectedNdjson: result.rejectedNdjson,
        batchId,
        syncWindowDays: args.windowDays,
        nextState,
      });
      accumulateStats(stats, result, loaded.addedRows);
      await finishRun(client, {
        batchId,
        status: "succeeded",
        stats,
        notes: {
          mode: runMode,
          dataset: manifest.id,
          file: path.basename(sourceFile),
          pages: 1,
          repairs: stats.repairs,
          maxDate: result.maxDate,
        },
      });
      await cleanup([result.acceptedNdjson, result.rejectedNdjson, ...(temporarySource ? [temporarySource] : [])]);
      console.log(JSON.stringify({ mode: runMode, dataset: manifest.id, batchId, status: "succeeded", ...stats }, null, 2));
      return;
    }

    // ---------- REST source: paginated full refresh or dated incremental ----------
    if (manifest.source.type === "rest") {
      if (args.mode === "incremental" && !dateField) {
        throw new Error("Incremental mode needs a date field in the manifest.");
      }
      const pageSize = manifest.source.pagination?.pageSize ?? 1000;
      if (args.dryRun) {
        const page = await fetchRestPage(manifest, { pageIndex: 0, limit: Math.min(pageSize, args.limit ?? pageSize) });
        const rawPath = path.join(args.outDir, `${batchId}-dry.json`);
        await writeFile(rawPath, JSON.stringify(page.rows), "utf8");
        const result = await engine.cleanFile(manifest, rawPath, { batchId, outDir: args.outDir });
        printDryRun(result);
        await cleanup([rawPath, result.acceptedNdjson, result.rejectedNdjson]);
        return;
      }
      client = await connect(requireConnectionString());
      await registerDataset(client, manifest);
      if (args.reset) await resetDataset(client, manifest.id);
      let state = await getState(client, manifest.id);
      if (args.mode === "incremental" && !state.backfillDone) {
        throw new Error("Backfill has not completed yet. Run with --backfill first, or use --reset --backfill.");
      }
      await startRun(client, {
        batchId,
        datasetId: manifest.id,
        sourceUrl: manifest.sourceUrl,
        mode: args.mode,
      });
      runStarted = true;
      const since = args.mode === "incremental" ? shiftSourceDate(state.watermark, args.lookbackDays) : undefined;
      const dateSource = dateField?.source;
      let remaining = args.limit;
      let pageIndex = state.backfillRowId && /^\d+$/.test(state.backfillRowId) ? Number(state.backfillRowId) : 0;
      let pageNo = 0;
      while (remaining === null || remaining > 0) {
        const limit = Math.min(pageSize, remaining ?? pageSize);
        const page = await fetchRestPage(manifest, { pageIndex, limit });
        if (page.rows.length === 0) {
          if (args.mode === "backfill" && !state.backfillDone) {
            state = { ...state, backfillDone: true };
            await saveState(client, manifest.id, state);
          }
          break;
        }
        const rows = since && dateSource ? page.rows.filter((row) => isOnOrAfter(row[dateSource], since)) : page.rows;
        const isLast = page.rows.length < limit;
        if (rows.length > 0) {
          const rawPath = path.join(args.outDir, `${batchId}-${manifest.id}-${args.mode}-${pageNo}.json`);
          await writeFile(rawPath, JSON.stringify(rows), "utf8");
          const result = await engine.cleanFile(manifest, rawPath, { batchId, outDir: args.outDir });
          const pageMax = result.maxDate ?? (dateField ? maxSourceDate(rows, dateField) : null);
          const watermark = laterWatermark(state.watermark, pageMax);
          const nextState: IngestState =
            args.mode === "backfill"
              ? { backfillRowId: String(pageIndex + 1), backfillDone: isLast, watermark }
              : { ...state, watermark };
          const loaded = await loadPage(client!, {
            manifest,
            acceptedNdjson: result.acceptedNdjson,
            rejectedNdjson: result.rejectedNdjson,
            batchId,
            syncWindowDays: args.windowDays,
            nextState,
          });
          accumulateStats(stats, result, loaded.addedRows);
          state = nextState;
          const files = [result.acceptedNdjson, result.rejectedNdjson];
          if (!args.keepRaw) files.push(rawPath);
          await cleanup(files);
          console.error(
            `[${manifest.id}/${args.mode}] page ${pageNo + 1}: +${result.rowsExtracted} rows, +${loaded.addedRows} added, total ${stats.rowsExtracted}`,
          );
          pageNo += 1;
        } else if (args.mode === "backfill" && isLast) {
          state = { ...state, backfillDone: true, backfillRowId: String(pageIndex + 1) };
          await saveState(client, manifest.id, state);
        }
        pageIndex += 1;
        if (remaining !== null) remaining -= page.rows.length;
        if (isLast) {
          if (args.mode === "backfill" && !state.backfillDone) {
            state = { ...state, backfillDone: true };
            await saveState(client, manifest.id, state);
          }
          break;
        }
      }
      const notes = {
        mode: args.mode,
        dataset: manifest.id,
        pages: stats.pages,
        repairs: stats.repairs,
        rejectionReasons: stats.rejectionReasons,
        cursor: manifest.source.pagination?.rowsPath ?? "",
        backfillDone: state.backfillDone,
      };
      await finishRun(client, { batchId, status: "succeeded", stats, notes });
      console.log(
        JSON.stringify(
          { mode: args.mode, dataset: manifest.id, batchId, status: "succeeded", backfillDone: state.backfillDone, ...stats },
          null,
          2,
        ),
      );
      return;
    }

    requireSocrata(manifest);
    if (args.mode === "incremental" && !dateField) {
      throw new Error("Incremental mode needs a date field in the manifest.");
    }

    // ---------- live dry-run: latest N rows ----------
    if (args.dryRun) {
      const limit = Math.min(args.limit ?? 20_000, args.pageSize);
      const orderField = manifest.source.dateField ?? manifest.source.cursorField ?? keyField.source;
      const page = await fetchPage(manifest, { order: `${orderField} DESC`, limit, appToken });
      const rawPath = path.join(args.outDir, `${batchId}-dry.json`);
      await writeFile(rawPath, JSON.stringify(page.rows), "utf8");
      const result = await engine.cleanFile(manifest, rawPath, { batchId, outDir: args.outDir });
      printDryRun(result);
      await cleanup([rawPath, result.acceptedNdjson, result.rejectedNdjson]);
      return;
    }

    // ---------- Socrata live load ----------
    client = await connect(requireConnectionString());
    await registerDataset(client, manifest);
    if (args.reset) await resetDataset(client, manifest.id);

    let state = await getState(client, manifest.id);
    if (args.mode === "incremental" && !state.backfillDone) {
      throw new Error("Backfill has not completed yet. Run with --backfill first, or use --reset --backfill.");
    }

    await startRun(client, {
      batchId,
      datasetId: manifest.id,
      sourceUrl: manifest.sourceUrl,
      mode: args.mode,
    });
    runStarted = true;

    let remaining = args.limit;
    let pageNo = 0;
    const runPage = async (
      rows: Record<string, unknown>[],
      nextState: IngestState,
    ): Promise<{ rowsExtracted: number; addedRows: number }> => {
      const rawPath = path.join(args.outDir, `${batchId}-${manifest.id}-${args.mode}-${pageNo}.json`);
      await writeFile(rawPath, JSON.stringify(rows), "utf8");
      const result = await engine.cleanFile(manifest, rawPath, { batchId, outDir: args.outDir });
      const pageMax = result.maxDate ?? (dateField ? maxSourceDate(rows, dateField) : null);
      const withWatermark: IngestState = {
        ...nextState,
        watermark: laterWatermark(state.watermark, pageMax),
      };
      const loaded = await loadPage(client!, {
        manifest,
        acceptedNdjson: result.acceptedNdjson,
        rejectedNdjson: result.rejectedNdjson,
        batchId,
        syncWindowDays: args.windowDays,
        nextState: withWatermark,
      });
      accumulateStats(stats, result, loaded.addedRows);
      state = withWatermark;
      const files = [result.acceptedNdjson, result.rejectedNdjson];
      if (!args.keepRaw) files.push(rawPath);
      await cleanup(files);
      console.error(
        `[${manifest.id}/${args.mode}] page ${pageNo + 1}: +${result.rowsExtracted} rows, +${loaded.addedRows} added, total ${stats.rowsExtracted}`,
      );
      pageNo += 1;
      return { rowsExtracted: result.rowsExtracted, addedRows: loaded.addedRows };
    };

    if (args.mode === "backfill") {
      const cursorField = manifest.source.cursorField!;
      while (remaining === null || remaining > 0) {
        const limit = Math.min(args.pageSize, remaining ?? args.pageSize);
        const where = state.backfillRowId ? `${cursorField} > '${escapeSoql(state.backfillRowId)}'` : undefined;
        const page = await fetchPage(manifest, { where, order: `${cursorField} ASC`, limit, appToken });
        if (page.rows.length === 0) {
          state = { ...state, backfillDone: true };
          await saveState(client, manifest.id, state);
          break;
        }
        const last = page.rows[page.rows.length - 1];
        const lastId = last[cursorField] == null ? null : String(last[cursorField]);
        if (!lastId) throw new Error(`Source page did not include the cursor field ${cursorField}.`);
        const isLast = page.rows.length < limit;
        await runPage(page.rows, {
          backfillRowId: lastId,
          backfillDone: isLast,
          watermark: state.watermark,
        });
        if (remaining !== null) remaining -= page.rows.length;
        if (isLast) break;
      }
    } else {
      const windowStart = shiftSourceDate(state.watermark, args.lookbackDays);
      let offset = 0;
      while (remaining === null || remaining > 0) {
        const limit = Math.min(args.pageSize, remaining ?? args.pageSize);
        const page = await fetchPage(manifest, {
          where: `${manifest.source.dateField} >= '${escapeSoql(windowStart)}'`,
          order: `${manifest.source.dateField} ASC, ${keyField.source} ASC`,
          limit,
          offset,
          appToken,
        });
        if (page.rows.length === 0) break;
        await runPage(page.rows, {
          backfillRowId: state.backfillRowId,
          backfillDone: state.backfillDone,
          watermark: state.watermark,
        });
        offset += page.rows.length;
        if (remaining !== null) remaining -= page.rows.length;
        if (page.rows.length < limit) break;
      }
    }

    const notes = {
      mode: args.mode,
      dataset: manifest.id,
      pages: stats.pages,
      repairs: stats.repairs,
      rejectionReasons: stats.rejectionReasons,
      cursor: args.mode === "backfill" ? state.backfillRowId : state.watermark,
      backfillDone: state.backfillDone,
    };
    await finishRun(client, { batchId, status: "succeeded", stats, notes });
    console.log(
      JSON.stringify(
        { mode: args.mode, dataset: manifest.id, batchId, status: "succeeded", backfillDone: state.backfillDone, ...stats },
        null,
        2,
      ),
    );
  } catch (error) {
    if (client && runStarted) {
      const message = error instanceof Error ? error.message : String(error);
      await finishRun(client, {
        batchId,
        status: "failed",
        stats,
        notes: {
          mode: sourceFile ? "file" : args.mode,
          dataset: manifest.id,
          error: message,
          pages: stats.pages,
          repairs: stats.repairs,
          rejectionReasons: stats.rejectionReasons,
        },
      }).catch(() => undefined);
    }
    throw error;
  } finally {
    engine.close();
    await client?.end().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
