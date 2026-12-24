import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listManifestIds, loadManifest } from "./manifest.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

async function main(): Promise<void> {
  const ids = await listManifestIds(repoRoot);
  if (ids.length === 0) {
    console.error("No manifests found in datasets/.");
    process.exit(1);
  }
  const failures: string[] = [];
  console.log(`Validating ${ids.length} dataset manifest(s) in datasets/`);
  for (const id of ids) {
    try {
      const m = await loadManifest(id, repoRoot);
      if (m.source.type !== "socrata") {
        if (m.source.path && !existsSync(path.resolve(repoRoot, m.source.path))) {
          failures.push(`${id}: source path does not exist: ${m.source.path}`);
          console.log(`  FAIL ${id}: source path missing`);
          continue;
        }
      }
      const key = m.fields.find((f) => f.key)!.source;
      const date = m.fields.find((f) => f.date)?.source ?? "(load time)";
      console.log(
        `  OK   ${m.id}: source=${m.source.type} fields=${m.fields.length} key=${key} date=${date} dimensions=${m.dimensions.length}`,
      );
    } catch (error) {
      failures.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      console.log(`  FAIL ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failures.length > 0) {
    console.error(`\n${failures.length} manifest(s) failed validation.`);
    process.exit(1);
  }
  console.log("All manifests are valid.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
