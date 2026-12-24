import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeSoql, fetchPage, maxSourceDate, shiftSourceDate } from "./extract.ts";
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
import type { RunStats } from "./types.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

interface Args {
  dataset: string;
  mode: "incremental" | "backfill";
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
    else if (arg === "--backfill") args.mode = "backfill";
    else if (arg === "--incremental") args.mode = "incremental";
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
  tsx src/cli.ts --dataset <id> --file <raw.json|csv> [--dry-run]

Dataset:
  --dataset <id|path>   Dataset manifest id under datasets/<id>.json, or a manifest path.
                        Default: DATASET env var, or the only manifest in datasets/.

Modes:
  --backfill      Socrata: walk the whole history with a keyset cursor (resumable).
                  CSV/JSON sources: load the manifest's path or URL once.
  --incremental   Fetch rows since the watermark minus lookback days and upsert.
                  Socrata sources with a date field only; requires a completed backfill.
  --file <path>   Clean/load a local JSON array, NDJSON or CSV file with the dataset rules.

Options:
  --limit <n>           Stop after N rows in this run.
  --page-size <n>       Rows per API page (default 50000, max 50000).
  --lookback-days <n>   Incremental overlap window (default LOOKBACK_DAYS or 3).
  --window-days <n>     Days of detail rows kept in Neon silver (default SYNC_WINDOW_DAYS or 90).
  --dry-run             Transform and print a summary only. Writes nothing to Postgres.
  --reset               Clear this dataset's silver/gold rows and ingest cursor first.
  --keep-raw            Keep raw page JSON files in --out-dir (default: delete after load).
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
    throw new Error(`Dataset "${manifest.id}" is a static ${manifest.source.type} source; loaded as a full refresh.`);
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
    const ext = manifest.source.type === "csv" ? "csv" : "json";
    const dest = path.join(outDir, `${batchId}-source.${ext}`);
    await writeFile(dest, Buffer.from(await response.arrayBuffer()));
    return { filePath: dest, temporary: true };
  }
  throw new Error(`Dataset "${manifest.id}" has no source path or url. Use --file <path>.`);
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

  if (manifest.source.type !== "socrata" && !args.file) {
    if (args.mode === "incremental") {
      throw new Error("Incremental mode needs a Socrata source with a date field. Use --backfill for a full refresh.");
    }
    const source = await resolveSourceFile(manifest, batchId, args.outDir);
    args.file = source.filePath;
    if (source.temporary) temporarySource = source.filePath;
  }

  try {
    // ---------- local file mode (and one-shot csv/json sources) ----------
    if (args.file) {
      const result = await engine.cleanFile(manifest, args.file, { batchId, outDir: args.outDir });
      if (args.dryRun) {
        printDryRun(result);
        await cleanup([result.acceptedNdjson, result.rejectedNdjson, ...(temporarySource ? [temporarySource] : [])]);
        return;
      }
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString) {
        throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or use --dry-run.");
      }
      client = await connect(connectionString);
      await registerDataset(client, manifest);
      if (args.reset) await resetDataset(client, manifest.id);
      const runMode = manifest.source.type === "socrata" ? "file" : "backfill";
      await startRun(client, {
        batchId,
        datasetId: manifest.id,
        sourceUrl: manifest.sourceUrl,
        mode: runMode,
      });
      runStarted = true;
      const loaded = await loadPage(client, {
        manifest,
        acceptedNdjson: result.acceptedNdjson,
        rejectedNdjson: result.rejectedNdjson,
        batchId,
        syncWindowDays: args.windowDays,
      });
      accumulateStats(stats, result, loaded.addedRows);
      if (manifest.source.type !== "socrata") {
        await saveState(client, manifest.id, { backfillRowId: null, backfillDone: true, watermark: null });
      }
      await finishRun(client, {
        batchId,
        status: "succeeded",
        stats,
        notes: { mode: runMode, dataset: manifest.id, file: path.basename(args.file), pages: 1, repairs: stats.repairs },
      });
      await cleanup([result.acceptedNdjson, result.rejectedNdjson, ...(temporarySource ? [temporarySource] : [])]);
      console.log(JSON.stringify({ mode: runMode, dataset: manifest.id, batchId, status: "succeeded", ...stats }, null, 2));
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

    // ---------- live load ----------
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or use --dry-run.");
    }
    client = await connect(connectionString);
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
    let complete = false;
    const runPage = async (rows: Record<string, unknown>[]): Promise<void> => {
      const rawPath = path.join(args.outDir, `${batchId}-${manifest.id}-${args.mode}-${pageNo}.json`);
      await writeFile(rawPath, JSON.stringify(rows), "utf8");
      const result = await engine.cleanFile(manifest, rawPath, { batchId, outDir: args.outDir });
      const loaded = await loadPage(client!, {
        manifest,
        acceptedNdjson: result.acceptedNdjson,
        rejectedNdjson: result.rejectedNdjson,
        batchId,
        syncWindowDays: args.windowDays,
      });
      accumulateStats(stats, result, loaded.addedRows);
      const files = [result.acceptedNdjson, result.rejectedNdjson];
      if (!args.keepRaw) files.push(rawPath);
      await cleanup(files);
      console.error(
        `[${manifest.id}/${args.mode}] page ${pageNo + 1}: +${result.rowsExtracted} rows, +${loaded.addedRows} added, total ${stats.rowsExtracted}`,
      );
      pageNo += 1;
    };

    if (args.mode === "backfill") {
      const cursorField = manifest.source.cursorField!;
      while (remaining === null || remaining > 0) {
        const limit = Math.min(args.pageSize, remaining ?? args.pageSize);
        const where = state.backfillRowId ? `${cursorField} > '${escapeSoql(state.backfillRowId)}'` : undefined;
        const page = await fetchPage(manifest, { where, order: `${cursorField} ASC`, limit, appToken });
        if (page.rows.length === 0) {
          complete = true;
          break;
        }
        await runPage(page.rows);
        const last = page.rows[page.rows.length - 1];
        const lastId = last[cursorField] == null ? null : String(last[cursorField]);
        if (!lastId) throw new Error(`Source page did not include the cursor field ${cursorField}.`);
        const maxDate = dateField ? maxSourceDate(page.rows, dateField) : null;
        state = {
          backfillRowId: lastId,
          backfillDone: false,
          watermark: maxDate && (!state.watermark || maxDate > state.watermark) ? maxDate : state.watermark,
        };
        await saveState(client, manifest.id, state);
        if (remaining !== null) remaining -= page.rows.length;
        if (page.rows.length < limit) {
          complete = true;
          break;
        }
      }
      if (complete) {
        state = { ...state, backfillDone: true };
        await saveState(client, manifest.id, state);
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
        await runPage(page.rows);
        const maxDate = dateField ? maxSourceDate(page.rows, dateField) : null;
        if (maxDate && (!state.watermark || maxDate > state.watermark)) {
          state = { ...state, watermark: maxDate };
        }
        await saveState(client, manifest.id, state);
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
          mode: args.file ? "file" : args.mode,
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
