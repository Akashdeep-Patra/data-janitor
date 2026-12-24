// Health check for alerting workflows.
// Usage:
//   node scripts/check-health.mjs
//   API_ORIGIN=http://127.0.0.1:8787 node scripts/check-health.mjs
// Exit code 1 when the API is down, data is stale, or a pipeline run failed in the last 24 hours.

const origin = (process.env.API_ORIGIN ?? "https://janitor-api.adeep8961.workers.dev").replace(/\/$/, "");

async function main() {
  let response;
  try {
    response = await fetch(`${origin}/api/health`, { headers: { "cache-control": "no-cache" } });
  } catch (error) {
    console.error(`health request failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  console.log(JSON.stringify({ status: response.status, body }, null, 2));
  const problems = [];
  if (!response.ok) problems.push(`HTTP ${response.status}`);
  if (!body || body.ok !== true) problems.push("ok is not true");
  if (body?.database !== "up") problems.push(`database is ${body?.database ?? "unknown"}`);
  if (body?.stale === true) problems.push("data is stale (no run in 48 hours)");
  if (Number(body?.failedRuns24h ?? 0) > 0) problems.push(`${body.failedRuns24h} failed run(s) in the last 24 hours`);
  if (problems.length > 0) {
    console.error(`health check failed: ${problems.join("; ")}`);
    process.exit(1);
  }
  console.log("health check passed");
}

await main();
