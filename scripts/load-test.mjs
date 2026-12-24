// Read-load test for the Data Janitor API (GET endpoints only).
// Usage:
//   node scripts/load-test.mjs
//   API_ORIGIN=http://127.0.0.1:8787 LOAD_TEST_REQUESTS=120 LOAD_TEST_CONCURRENCY=12 node scripts/load-test.mjs

const origin = (process.env.API_ORIGIN ?? "https://janitor-api.adeep8961.workers.dev").replace(/\/$/, "");
const totalRequests = Number(process.env.LOAD_TEST_REQUESTS ?? 240);
const concurrency = Number(process.env.LOAD_TEST_CONCURRENCY ?? 12);

const datasetList = await (await fetch(`${origin}/api/datasets`)).json();
const dataset = process.env.LOAD_TEST_DATASET ?? datasetList[0]?.id;
if (!dataset) throw new Error("No dataset registered. Load a dataset first.");
const overview = await (await fetch(`${origin}/api/overview?dataset=${encodeURIComponent(dataset)}`)).json();
const dimension = overview?.dimensions?.[0] ?? overview?.dataset?.dimensions?.[0];
const q = `dataset=${encodeURIComponent(dataset)}`;
const routes = [
  "/api/health",
  "/api/datasets",
  `/api/overview?${q}`,
  `/api/daily?${q}&days=365`,
  ...(dimension ? [`/api/dimension?${q}&name=${encodeURIComponent(dimension)}&limit=10`] : []),
  `/api/runs?${q}&limit=10`,
];

const samples = new Map(routes.map((route) => [route, []]));
const all = [];

async function hit(route) {
  const started = performance.now();
  let status = 0;
  try {
    const response = await fetch(`${origin}${route}`, {
      headers: { "cache-control": "no-cache" },
    });
    await response.arrayBuffer();
    status = response.status;
  } catch {
    status = 0;
  }
  const ms = performance.now() - started;
  const sample = { route, ms, status };
  all.push(sample);
  samples.get(route).push(sample);
}

function percentile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

function summarize(items) {
  const round = (n) => Math.round(n * 10) / 10;
  return {
    requests: items.length,
    errors: items.filter((item) => item.status !== 200).length,
    p50_ms: round(percentile(items.map((item) => item.ms), 0.5)),
    p95_ms: round(percentile(items.map((item) => item.ms), 0.95)),
    p99_ms: round(percentile(items.map((item) => item.ms), 0.99)),
    max_ms: round(Math.max(...items.map((item) => item.ms))),
  };
}

// One warm-up request per route, then the measured run.
for (const route of routes) await hit(route);
samples.forEach((items) => items.splice(0, items.length));
all.splice(0, all.length);

const queue = [];
for (let i = 0; i < totalRequests; i += 1) queue.push(routes[i % routes.length]);
let next = 0;
const startedAt = performance.now();
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < queue.length) {
      const route = queue[next];
      next += 1;
      await hit(route);
    }
  }),
);
const wallSeconds = (performance.now() - startedAt) / 1000;

console.log(
  JSON.stringify(
    {
      at: new Date().toISOString(),
      origin,
      concurrency,
      wall_s: Math.round(wallSeconds * 10) / 10,
      throughput_rps: Math.round((all.length / wallSeconds) * 10) / 10,
      total: summarize(all),
      by_route: Object.fromEntries(routes.map((route) => [route, summarize(samples.get(route))])),
    },
    null,
    2,
  ),
);
