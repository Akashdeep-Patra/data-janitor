import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  escapeSoql,
  fetchPage,
  maxCreatedDate,
  readRawFile,
  shiftSourceDate,
} from "./extract.ts";
import {
  accumulateStats,
  connect,
  emptyStats,
  finishRun,
  getState,
  loadPage,
  resetAll,
  saveState,
  startRun,
} from "./load.ts";
import { TransformEngine } from "./transform.ts";
import { NYC311_SOURCE_URL, type RunStats } from "./types.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const SOURCE = "nyc311";

interface Args {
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
    mode: "incremental",
    file: null,
    limit: null,
    pageSize: 50_000,
    dryRun: false,
    reset: false,
    keepRaw: false,
    outDir: path.join(repoRoot, "data", "raw"),
    lookbackDays: positiveInt(process.env.NYC311_LOOKBACK_DAYS ?? "3", "NYC311_LOOKBACK_DAYS"),
    windowDays: positiveInt(process.env.SYNC_WINDOW_DAYS ?? "90", "SYNC_WINDOW_DAYS"),
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--file") {
      const input = argv[++i] ?? "";
      const fromRoot = path.resolve(repoRoot, input);
      args.file = path.isAbsolute(input) || existsSync(fromRoot) ? fromRoot : path.resolve(input);
    } else if (arg === "--limit") {
      args.limit = positiveInt(argv[++i], "--limit");
    } else if (arg === "--page-size") {
      args.pageSize = Math.min(positiveInt(argv[++i], "--page-size"), 50_000);
    } else if (arg === "--lookback-days") {
      args.lookbackDays = positiveInt(argv[++i], "--lookback-days");
    } else if (arg === "--window-days") {
      args.windowDays = positiveInt(argv[++i], "--window-days");
    } else if (arg === "--out-dir") {
      args.outDir = path.resolve(argv[++i] ?? "");
    } else if (arg === "--backfill") args.mode = "backfill";
    else if (arg === "--incremental") args.mode = "incremental";
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--reset") args.reset = true;
    else if (arg === "--keep-raw") args.keepRaw = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

const HELP = `Data Janitor pipeline (DuckDB transform engine, Neon serving store)

Usage:
  tsx src/cli.ts --backfill [--limit N] [--dry-run] [--reset]
  tsx src/cli.ts --incremental
  tsx src/cli.ts --file <raw.json> [--dry-run]

Modes:
  --backfill      Walk the whole NYC 311 history with a :id keyset cursor.
                  Safe to stop and resume. Use --limit for a bounded test.
  --incremental   Fetch rows since the watermark minus lookback days and upsert.
                  Requires a completed backfill (use --reset to start over).
  --file <path>   Clean/load a local JSON array (sample fixture or export).

Options:
  --limit <n>           Stop after N rows in this run.
  --page-size <n>       Rows per API page (default 50000, max 50000).
  --lookback-days <n>   Incremental overlap window (default NYC311_LOOKBACK_DAYS or 3).
  --window-days <n>     Days of detail rows kept in Neon silver (default SYNC_WINDOW_DAYS or 90).
  --dry-run             Transform and print a summary only. Writes nothing to Postgres.
  --reset               Truncate silver/gold/dims/rejects and clear the ingest cursor first.
  --keep-raw            Keep raw page JSON files in --out-dir (default: delete after load).
  --out-dir <path>      Temp/raw directory (default data/raw).
  --help                Show this help.

Environment:
  DATABASE_URL          Neon connection string (required unless --dry-run).
  SODA_APP_TOKEN        Optional Socrata token for higher rate limits.
`;

async function cleanup(files: string[]): Promise<void> {
  for (const file of files) {
    await rm(file, { force: true }).catch(() => undefined);
  }
}

function printDryRun(
  result: Awaited<ReturnType<TransformEngine["cleanFile"]>>,
  rowsExtracted: number,
): void {
  console.log(
    JSON.stringify(
      {
        mode: "dry-run",
        rowsExtracted,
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

async function main(): Promise<void> {
  if (existsSync(path.join(repoRoot, ".env"))) {
    process.loadEnvFile(path.join(repoRoot, ".env"));
  }
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  await mkdir(args.outDir, { recursive: true });
  const engine = await TransformEngine.create();
  const batchId = randomUUID();
  const stats: RunStats = emptyStats();
  let client: Awaited<ReturnType<typeof connect>> | null = null;
  let runStarted = false;
  const appToken = process.env.SODA_APP_TOKEN || undefined;

  try {
    // ---------- local file mode ----------
    if (args.file) {
      const rawRows = await readRawFile(args.file);
      const result = await engine.cleanFile(args.file, { batchId, outDir: args.outDir });
      if (args.dryRun) {
        printDryRun(result, rawRows.length);
        await cleanup([result.acceptedNdjson, result.rejectedNdjson]);
        return;
      }
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString) {
        throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or use --dry-run.");
      }
      client = await connect(connectionString);
      if (args.reset) await resetAll(client, SOURCE);
      await startRun(client, {
        batchId,
        source: SOURCE,
        sourceUrl: `file://${path.basename(args.file)}`,
        mode: "file",
      });
      runStarted = true;
      const loaded = await loadPage(client, {
        acceptedNdjson: result.acceptedNdjson,
        rejectedNdjson: result.rejectedNdjson,
        batchId,
        syncWindowDays: args.windowDays,
      });
      accumulateStats(stats, result, loaded.addedRows);
      await finishRun(client, {
        batchId,
        status: "succeeded",
        stats,
        notes: { mode: "file", file: path.basename(args.file), pages: 1, repairs: stats.repairs },
      });
      await cleanup([result.acceptedNdjson, result.rejectedNdjson]);
      console.log(JSON.stringify({ mode: "file", batchId, status: "succeeded", ...stats }, null, 2));
      return;
    }

    // ---------- live dry-run: latest N rows ----------
    if (args.dryRun) {
      const limit = Math.min(args.limit ?? 20_000, args.pageSize);
      const page = await fetchPage({
        order: "created_date DESC",
        limit,
        appToken,
      });
      const rawPath = path.join(args.outDir, `${batchId}-dry.json`);
      await writeFile(rawPath, JSON.stringify(page.rows), "utf8");
      const result = await engine.cleanFile(rawPath, { batchId, outDir: args.outDir });
      printDryRun(result, page.rows.length);
      await cleanup([rawPath, result.acceptedNdjson, result.rejectedNdjson]);
      return;
    }

    // ---------- live load ----------
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set. Copy .env.example to .env, or use --dry-run.");
    }
    client = await connect(connectionString);
    if (args.reset) await resetAll(client, SOURCE);

    let state = await getState(client, SOURCE);
    if (args.mode === "incremental" && !state.backfillDone) {
      throw new Error(
        "Backfill has not completed yet. Run with --backfill first, or use --reset --backfill.",
      );
    }

    await startRun(client, {
      batchId,
      source: SOURCE,
      sourceUrl: NYC311_SOURCE_URL,
      mode: args.mode,
    });
    runStarted = true;

    let remaining = args.limit;
    let pageNo = 0;
    let complete = false;
    const runPage = async (rows: Record<string, unknown>[]): Promise<void> => {
      const rawPath = path.join(args.outDir, `${batchId}-${args.mode}-${pageNo}.json`);
      await writeFile(rawPath, JSON.stringify(rows), "utf8");
      const result = await engine.cleanFile(rawPath, { batchId, outDir: args.outDir });
      const loaded = await loadPage(client!, {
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
        `[${args.mode}] page ${pageNo + 1}: +${result.rowsExtracted} rows, +${loaded.addedRows} added, total ${stats.rowsExtracted}`,
      );
      pageNo += 1;
    };

    if (args.mode === "backfill") {
      while (remaining === null || remaining > 0) {
        const limit = Math.min(args.pageSize, remaining ?? args.pageSize);
        const where = state.backfillRowId
          ? `:id > '${escapeSoql(state.backfillRowId)}'`
          : undefined;
        const page = await fetchPage({ where, order: ":id ASC", limit, appToken });
        if (page.rows.length === 0) {
          complete = true;
          break;
        }
        await runPage(page.rows);
        const last = page.rows[page.rows.length - 1];
        const lastId = typeof last[":id"] === "string" ? (last[":id"] as string) : null;
        if (!lastId) throw new Error("Socrata page did not include the :id cursor field.");
        const maxDate = maxCreatedDate(page.rows);
        state = {
          backfillRowId: lastId,
          backfillDone: false,
          watermark:
            maxDate && (!state.watermark || maxDate > state.watermark)
              ? maxDate
              : state.watermark,
        };
        await saveState(client, SOURCE, state);
        if (remaining !== null) remaining -= page.rows.length;
        if (page.rows.length < limit) {
          complete = true;
          break;
        }
      }
      if (complete) {
        state = { ...state, backfillDone: true };
        await saveState(client, SOURCE, state);
      }
    } else {
      const windowStart = shiftSourceDate(state.watermark, args.lookbackDays);
      let offset = 0;
      while (remaining === null || remaining > 0) {
        const limit = Math.min(args.pageSize, remaining ?? args.pageSize);
        const page = await fetchPage({
          where: `created_date >= '${escapeSoql(windowStart)}'`,
          order: "created_date ASC, unique_key ASC",
          limit,
          offset,
          appToken,
        });
        if (page.rows.length === 0) break;
        await runPage(page.rows);
        const maxDate = maxCreatedDate(page.rows);
        if (maxDate && (!state.watermark || maxDate > state.watermark)) {
          state = { ...state, watermark: maxDate };
        }
        await saveState(client, SOURCE, state);
        offset += page.rows.length;
        if (remaining !== null) remaining -= page.rows.length;
        if (page.rows.length < limit) break;
      }
    }

    const notes = {
      mode: args.mode,
      pages: stats.pages,
      repairs: stats.repairs,
      rejectionReasons: stats.rejectionReasons,
      cursor: args.mode === "backfill" ? state.backfillRowId : state.watermark,
      backfillDone: state.backfillDone,
    };
    await finishRun(client, { batchId, status: "succeeded", stats, notes });
    console.log(
      JSON.stringify(
        { mode: args.mode, batchId, status: "succeeded", backfillDone: state.backfillDone, ...stats },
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
