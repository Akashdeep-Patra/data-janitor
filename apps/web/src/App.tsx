import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  fetchDaily,
  fetchDatasets,
  fetchDimension,
  fetchOverview,
  fetchRuns,
  type DashboardConfig,
} from "./api";

const NUMBER = new Intl.NumberFormat("en-US");
const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const BAR_COLORS = ["#0f6f68", "#2c8c82", "#c96a2b", "#8a6d3b", "#5f6b7a", "#9a8f7a"];
const DEFAULT_DATASET = import.meta.env.VITE_DATASET ?? "";

function fmtDay(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function fmtDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function shortDay(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function percent(part: number, total: number): string {
  if (!total) return "0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

function Kpi({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <article className="kpi">
      <p className="label">{label}</p>
      <p className="kpi-value">{value}</p>
      <p className="hint">{hint}</p>
    </article>
  );
}

export default function App() {
  const datasets = useQuery({ queryKey: ["datasets"], queryFn: fetchDatasets });
  const [selected, setSelected] = useState<string>(DEFAULT_DATASET);

  useEffect(() => {
    const list = datasets.data;
    if (!list || list.length === 0) return;
    if (selected && list.some((item) => item.id === selected)) return;
    const preferred = list.find((item) => item.id === DEFAULT_DATASET);
    setSelected((preferred ?? list[0]).id);
  }, [datasets.data, selected]);

  const overview = useQuery({
    queryKey: ["overview", selected],
    queryFn: () => fetchOverview(selected),
    enabled: Boolean(selected),
  });
  const dashboard: DashboardConfig = overview.data?.dataset.dashboard ?? {};
  const barDim = dashboard.bar?.dimension;
  const rankDim = dashboard.ranking?.dimension;
  const rankLimit = dashboard.ranking?.limit ?? 10;

  const daily = useQuery({
    queryKey: ["daily", selected, 60],
    queryFn: () => fetchDaily(selected, 60),
    enabled: overview.isSuccess,
  });
  const bars = useQuery({
    queryKey: ["dimension", selected, barDim],
    queryFn: () => fetchDimension(selected, barDim!, 10),
    enabled: overview.isSuccess && Boolean(barDim),
  });
  const ranking = useQuery({
    queryKey: ["dimension", selected, rankDim, rankLimit],
    queryFn: () => fetchDimension(selected, rankDim!, rankLimit),
    enabled: overview.isSuccess && Boolean(rankDim),
  });
  const runs = useQuery({
    queryKey: ["runs", selected, 8],
    queryFn: () => fetchRuns(selected, 8),
    enabled: overview.isSuccess,
  });

  const latest = overview.data?.latestRun ?? null;
  const info = overview.data?.dataset;
  const dimensions = overview.data?.dimensions ?? {};

  return (
    <div className="page">
      <header className="masthead">
        <div>
          <p className="eyebrow">Data Janitor / Dataset-aware proof</p>
          <h1>{dashboard.headline ?? "Public data, cleaned."}</h1>
          <p className="lede">
            {dashboard.lede ??
              "Any dataset described by a manifest goes through one pipeline, one warehouse, and one dashboard."}
          </p>
        </div>
        <div className="stamp">
          <label className="label" htmlFor="dataset-picker">
            Dataset
          </label>
          <select
            id="dataset-picker"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
            disabled={!datasets.data || datasets.data.length === 0}
          >
            {(datasets.data ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
            {!datasets.data?.some((item) => item.id === selected) && (
              <option value={selected}>{selected}</option>
            )}
          </select>
          <p className="label" style={{ marginTop: 12 }}>
            Last pipeline run
          </p>
          <p className="stamp-value">{latest ? fmtDateTime(latest.finishedAt) : "—"}</p>
          <p className="hint">{dashboard.sourceNote ?? "Source: manifest"}</p>
        </div>
      </header>

      {overview.isLoading && <section className="panel notice">Loading the warehouse…</section>}

      {overview.isError && (
        <section className="panel notice error">
          <h2>The API is not connected yet</h2>
          <p>
            Start the Worker with a Neon connection string, load data with the pipeline, then reload
            this page.
          </p>
          <p className="hint">Error: {(overview.error as Error).message}</p>
        </section>
      )}

      {overview.isSuccess && overview.data.totalRequests === 0 && (
        <section className="panel notice">
          <h2>No cleaned rows yet for this dataset</h2>
          <p>
            Run <code>pnpm pipeline -- --dataset {selected} --backfill</code> or load a file, then
            reload.
          </p>
        </section>
      )}

      {overview.isSuccess && overview.data.totalRequests > 0 && (
        <>
          <section className="kpi-grid" aria-label="Key numbers">
            <Kpi
              label="Clean records"
              value={NUMBER.format(overview.data.totalRequests)}
              hint="Rows cleaned across the full history"
            />
            <Kpi
              label="Date span"
              value={`${fmtDay(overview.data.firstRequestAt)} – ${fmtDay(overview.data.lastRequestAt)}`}
              hint="Date range in the full history"
            />
            {(dashboard.kpis ?? []).map((kpi) => (
              <Kpi
                key={kpi.dimension}
                label={kpi.label}
                value={NUMBER.format(dimensions[kpi.dimension] ?? 0)}
                hint={kpi.hint}
              />
            ))}
          </section>

          <section className="panel-grid">
            <article className="panel chart-panel wide">
              <header className="panel-head">
                <div>
                  <p className="label">Volume</p>
                  <h2>Records per day</h2>
                </div>
                <p className="hint">Last 60 days</p>
              </header>
              {daily.isLoading ? (
                <p className="hint">Loading…</p>
              ) : (
                <div className="chart">
                  <ResponsiveContainer width="100%" height={260}>
                    <AreaChart data={daily.data ?? []} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                      <defs>
                        <linearGradient id="volume" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#0f6f68" stopOpacity={0.35} />
                          <stop offset="100%" stopColor="#0f6f68" stopOpacity={0.02} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid stroke="#e3dccd" strokeDasharray="3 3" vertical={false} />
                      <XAxis
                        dataKey="day"
                        tickFormatter={shortDay}
                        tick={{ fontSize: 11, fill: "#6b6f66" }}
                        tickLine={false}
                        axisLine={{ stroke: "#d9d2c3" }}
                        minTickGap={24}
                      />
                      <YAxis
                        tickFormatter={(value) => COMPACT.format(Number(value))}
                        tick={{ fontSize: 11, fill: "#6b6f66" }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          background: "#fffdf8",
                          border: "1px solid #d9d2c3",
                          borderRadius: 6,
                          fontSize: 12,
                        }}
                      />
                      <Area type="monotone" dataKey="requests" stroke="#0f6f68" strokeWidth={2} fill="url(#volume)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>

            {dashboard.bar && (
              <article className="panel chart-panel">
                <header className="panel-head">
                  <div>
                    <p className="label">{dashboard.bar.label}</p>
                    <h2>{dashboard.bar.title}</h2>
                  </div>
                </header>
                {bars.isLoading ? (
                  <p className="hint">Loading…</p>
                ) : (
                  <div className="chart">
                    <ResponsiveContainer width="100%" height={260}>
                      <BarChart data={bars.data ?? []} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 0 }}>
                        <CartesianGrid stroke="#e3dccd" strokeDasharray="3 3" horizontal={false} />
                        <XAxis type="number" hide />
                        <YAxis
                          type="category"
                          dataKey="value"
                          width={112}
                          tick={{ fontSize: 11, fill: "#3d423b" }}
                          tickLine={false}
                          axisLine={false}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(15,111,104,0.06)" }}
                          contentStyle={{
                            background: "#fffdf8",
                            border: "1px solid #d9d2c3",
                            borderRadius: 6,
                            fontSize: 12,
                          }}
                        />
                        <Bar dataKey="requests" radius={[0, 4, 4, 0]} barSize={18}>
                          {(bars.data ?? []).map((entry, index) => (
                            <Cell key={entry.value} fill={BAR_COLORS[index % BAR_COLORS.length]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </article>
            )}
          </section>

          <section className="panel-grid">
            {dashboard.ranking && (
              <article className="panel wide">
                <header className="panel-head">
                  <div>
                    <p className="label">{dashboard.ranking.label}</p>
                    <h2>{dashboard.ranking.title}</h2>
                  </div>
                  <p className="hint">Share of clean records</p>
                </header>
                <table className="table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{dashboard.ranking.itemLabel}</th>
                      <th className="num">Records</th>
                      <th className="num">Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(ranking.data ?? []).map((row, index) => (
                      <tr key={row.value}>
                        <td className="hint">{String(index + 1).padStart(2, "0")}</td>
                        <td>{row.value}</td>
                        <td className="num">{NUMBER.format(row.requests)}</td>
                        <td className="num">{percent(row.requests, overview.data.totalRequests)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </article>
            )}

            <article className="panel quality">
              <header className="panel-head">
                <div>
                  <p className="label">Quality gate</p>
                  <h2>Latest pipeline run</h2>
                </div>
              </header>
              {latest ? (
                <dl className="quality-list">
                  <div>
                    <dt>Status</dt>
                    <dd>
                      <span className={`badge ${latest.status}`}>{latest.status}</span>
                    </dd>
                  </div>
                  <div>
                    <dt>Rows extracted</dt>
                    <dd>{NUMBER.format(latest.rowsExtracted)}</dd>
                  </div>
                  <div>
                    <dt>Accepted</dt>
                    <dd>{NUMBER.format(latest.rowsAccepted)}</dd>
                  </div>
                  <div>
                    <dt>Rejected to quarantine</dt>
                    <dd>{NUMBER.format(latest.rowsRejected)}</dd>
                  </div>
                  <div>
                    <dt>Duplicates removed</dt>
                    <dd>{NUMBER.format(latest.duplicatesRemoved)}</dd>
                  </div>
                  <div>
                    <dt>Started</dt>
                    <dd>{fmtDateTime(latest.startedAt)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="hint">No pipeline run recorded.</p>
              )}
              {runs.data && runs.data.length > 0 && (
                <div className="run-history">
                  <p className="label">Recent runs</p>
                  <ul className="run-list">
                    {runs.data.slice(0, 6).map((run) => (
                      <li key={run.batchId}>
                        <span className={`badge ${run.status}`}>{run.status}</span>
                        <span className="run-mode">{run.mode}</span>
                        <span className="run-rows">{NUMBER.format(run.rowsAccepted)} rows</span>
                        <span className="hint">{fmtDateTime(run.finishedAt ?? run.startedAt)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </article>
          </section>
        </>
      )}

      <footer className="footer">
        <p>
          Source:{" "}
          {info?.sourceUrl ? <a href={info.sourceUrl}>{info.title}</a> : "dataset manifest"}.
          {" "}Cleaning rules come from <code>datasets/{info?.id ?? "<id>"}.json</code>. Values that fail a
          rule are nulled and counted; rows that fail required checks stay in Postgres with reasons.
        </p>
      </footer>
    </div>
  );
}
