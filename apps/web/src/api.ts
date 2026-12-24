export interface LatestRun {
  batchId: string;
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

export interface Overview {
  totalRequests: number;
  firstRequestAt: string | null;
  lastRequestAt: string | null;
  agencies: number;
  problems: number;
  latestRun: LatestRun | null;
}

export interface DailyPoint {
  day: string;
  requests: number;
}

export interface BoroughPoint {
  borough: string;
  requests: number;
}

export interface ProblemPoint {
  problem: string;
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

export type RunItem = LatestRun;

export const fetchOverview = () => getJson<Overview>("/overview");
export const fetchRuns = (limit: number) => getJson<RunItem[]>(`/runs?limit=${limit}`);
export const fetchDaily = (days: number) => getJson<DailyPoint[]>(`/daily?days=${days}`);
export const fetchBoroughs = () => getJson<BoroughPoint[]>("/boroughs");
export const fetchTopProblems = (limit: number) =>
  getJson<ProblemPoint[]>(`/top-problems?limit=${limit}`);
