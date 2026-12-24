import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Client } = pg;
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const migrationsDir = path.join(repoRoot, "db", "migrations");

export async function migrate(connectionString: string): Promise<string[]> {
  const client = new Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS meta");
    await client.query(`
      CREATE TABLE IF NOT EXISTS meta.schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const files = (await readdir(migrationsDir))
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const { rows } = await client.query<{ name: string }>(
      "SELECT name FROM meta.schema_migrations",
    );
    const done = new Set(rows.map((r) => r.name));

    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO meta.schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.end();
  }
  return applied;
}

const isEntrypoint = process.argv[1] === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  if (process.env.DATABASE_URL === undefined) {
    try {
      process.loadEnvFile(path.join(repoRoot, ".env"));
    } catch {
      // no .env file; fall through to the check below
    }
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is not set. Copy .env.example to .env and add your Neon string.");
    process.exit(1);
  }
  migrate(connectionString)
    .then((applied) => {
      console.log(
        applied.length === 0
          ? "Schema is up to date. No migrations applied."
          : `Applied migrations: ${applied.join(", ")}`,
      );
    })
    .catch((error: unknown) => {
      console.error("Migration failed:", error);
      process.exit(1);
    });
}
