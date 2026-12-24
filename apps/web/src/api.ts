export interface LatestRun {
  batchId: string;
  datasetId?: string;
  source: string;
  mode: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  rowsExtracted: number;
  rowsAccepted: number;
  rowsRejected: number;
  duplicatesRemoved: number;
  notes: string | null;
}

export interface DatasetItem {
  id: string;
  title: string;
  description: string | null;
  sourceUrl: string | null;
  updatedAt: string;
}

export interface DashboardConfig {
  headline?: string;
  lede?: string;
  sourceNote?: string;
  kpis?: { dimension: string; label: string; hint: string }[];
  bar?: { dimension: string; label: string; title: string };
  ranking?: { dimension: string; label: string; title: string; itemLabel: string; limit: number };
}

export interface DatasetInfo {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  dimensions: string[];
  dashboard: DashboardConfig | null;
}

export interface Overview {
  dataset: DatasetInfo;
  totalRequests: number;
  firstRequestAt: string | null;
  lastRequestAt: string | null;
  dimensions: Record<string, number>;
  agencies: number;
  problems: number;
  latestRun: LatestRun | null;
}

export interface DailyPoint {
  day: string;
  requests: number;
}

export interface DimensionPoint {
  value: string;
  requests: number;
}

const API_BASE = (import.meta.env.VITE_API_URL ?? "/api").replace(/\/$/, "");

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`);
  if (!response.ok) {
    let message = `API returned ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // body was not JSON
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

function withDataset(dataset: string, params: Record<string, string | number> = {}): string {
  const query = new URLSearchParams({ dataset });
  for (const [key, value] of Object.entries(params)) query.set(key, String(value));
  return query.toString();
}

export type RunItem = LatestRun;

export const fetchDatasets = () => getJson<DatasetItem[]>("/datasets");
export const fetchOverview = (dataset: string) =>
  getJson<Overview>(`/overview?${withDataset(dataset)}`);
export const fetchRuns = (dataset: string, limit: number) =>
  getJson<RunItem[]>(`/runs?${withDataset(dataset, { limit })}`);
export const fetchDaily = (dataset: string, days: number) =>
  getJson<DailyPoint[]>(`/daily?${withDataset(dataset, { days })}`);
export const fetchDimension = (dataset: string, name: string, limit: number) =>
  getJson<DimensionPoint[]>(`/dimension?${withDataset(dataset, { name, limit })}`);
