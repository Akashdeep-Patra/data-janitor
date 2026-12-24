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
  details?: Record<string, unknown> | null;
}

export interface DatasetItem {
  id: string;
  title: string;
  description: string | null;
  sourceUrl: string | null;
  updatedAt: string;
  isDefault?: boolean;
}

export interface DashboardBar {
  dimension: string;
  label: string;
  title: string;
}

export interface DashboardRanking {
  dimension: string;
  label: string;
  title: string;
  itemLabel: string;
  limit: number;
}

export interface DashboardConfig {
  headline?: string;
  lede?: string;
  sourceNote?: string;
  kpis?: { dimension: string; label: string; hint: string }[];
  bar?: DashboardBar;
  ranking?: DashboardRanking;
  bars?: DashboardBar[];
  rankings?: DashboardRanking[];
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

export interface SystemDataset {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  sourceType: string;
  timezone: string;
  updatedAt: string;
  dimensions: { name: string; values: number }[];
  fields: { target: string; source: string; type: string; rules: string[] }[];
  expectedRecords: number | null;
  progressPct: number | null;
  recordCount: number;
  recentRows: number;
  rejects: number;
  rejectReasons: { reason: string; count: number }[];
  runs: number;
  state: {
    backfillDone: boolean;
    cursor: string | null;
    watermark: string | null;
    updatedAt: string;
  } | null;
  latestRun: LatestRun | null;
}

export interface SystemInfo {
  generatedAt: string;
  totals: { datasets: number; records: number; rejects: number; runs: number };
  capabilities: {
    sources: { id: string; label: string; detail: string }[];
    fieldTypes: string[];
    rules: string[];
    flow: string[];
    storage: string;
  };
  datasets: SystemDataset[];
  recentRuns: LatestRun[];
}

const API_BASE = (import.meta.env?.VITE_API_URL ?? "/api").replace(/\/$/, "");

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`);
  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // body was not JSON
    }
    throw new Error(apiErrorMessage(response.status, body));
  }
  return (await response.json()) as T;
}

function withDataset(dataset: string, params: Record<string, string | number> = {}): string {
  const query = new URLSearchParams({ dataset });
  for (const [key, value] of Object.entries(params)) query.set(key, String(value));
  return query.toString();
}

/** Choose the dataset to show: the current one if valid, else the default, else the first. */
export function chooseDataset(
  list: { id: string; isDefault?: boolean }[],
  selected: string,
  fallback: string,
): string {
  if (list.length === 0) return selected;
  if (selected && list.some((item) => item.id === selected)) return selected;
  const preferred = list.find((item) => item.isDefault) ?? list.find((item) => item.id === fallback);
  return (preferred ?? list[0]).id;
}

/** Human-readable message for a failed API read. */
export function apiErrorMessage(status: number, body: unknown): string {
  if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
    return (body as { error: string }).error;
  }
  return `API returned ${status}`;
}

export type RunItem = LatestRun;

export const fetchDatasets = () => getJson<DatasetItem[]>("/datasets");
export const fetchSystem = () => getJson<SystemInfo>("/system");
export const fetchOverview = (dataset: string) =>
  getJson<Overview>(`/overview?${withDataset(dataset)}`);
export const fetchRuns = (dataset: string, limit: number) =>
  getJson<RunItem[]>(`/runs?${withDataset(dataset, { limit })}`);
export const fetchDaily = (dataset: string, days: number) =>
  getJson<DailyPoint[]>(`/daily?${withDataset(dataset, { days })}`);
export const fetchDimension = (dataset: string, name: string, limit: number) =>
  getJson<DimensionPoint[]>(`/dimension?${withDataset(dataset, { name, limit })}`);
