import { useEffect, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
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
  chooseDataset,
  fetchDaily,
  fetchDatasets,
  fetchDimension,
  fetchOverview,
  fetchRuns,
  fetchSystem,
  type DashboardConfig,
  type LatestRun,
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

function repairSummary(run: LatestRun): string | null {
  const repairs = run.details?.repairs as Record<string, number> | undefined;
  if (!repairs) return null;
  const entries = Object.entries(repairs).filter(([, count]) => count > 0);
  return entries.length > 0 ? entries.map(([field, count]) => `${field}: ${NUMBER.format(count)}`).join(", ") : null;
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
  const system = useQuery({ queryKey: ["system"], queryFn: fetchSystem });
  const [view, setView] = useState<"overview" | "system">("overview");
  const [selected, setSelected] = useState<string>(DEFAULT_DATASET);

  useEffect(() => {
    const list = datasets.data;
    if (!list || list.length === 0) return;
    const next = chooseDataset(list, selected, DEFAULT_DATASET);
    if (next !== selected) setSelected(next);
  }, [datasets.data, selected]);

  const overview = useQuery({
    queryKey: ["overview", selected],
    queryFn: () => fetchOverview(selected),
    enabled: Boolean(selected),
  });
  const dashboard: DashboardConfig = overview.data?.dataset.dashboard ?? {};
  const barConfigs = dashboard.bars ?? (dashboard.bar ? [dashboard.bar] : []);
  const rankingConfigs = dashboard.rankings ?? (dashboard.ranking ? [dashboard.ranking] : []);

  const daily = useQuery({
    queryKey: ["daily", selected, 60],
    queryFn: () => fetchDaily(selected, 60),
    enabled: overview.isSuccess,
  });
  const barQueries = useQueries({
    queries: barConfigs.map((bar) => ({
      queryKey: ["dimension", selected, bar.dimension, 10],
      queryFn: () => fetchDimension(selected, bar.dimension, 10),
      enabled: overview.isSuccess,
    })),
  });
  const rankingQueries = useQueries({
    queries: rankingConfigs.map((ranking) => ({
      queryKey: ["dimension", selected, ranking.dimension, ranking.limit ?? 10],
      queryFn: () => fetchDimension(selected, ranking.dimension, ranking.limit ?? 10),
      enabled: overview.isSuccess,
    })),
  });
  const runs = useQuery({
    queryKey: ["runs", selected, 8],
    queryFn: () => fetchRuns(selected, 8),
    enabled: overview.isSuccess,
  });

  const latest = overview.data?.latestRun ?? null;
  const info = overview.data?.dataset;
  const dimensions = overview.data?.dimensions ?? {};
  const repairs = latest ? repairSummary(latest) : null;
  const sys = system.data;
  const headerRun = view === "system" ? (sys?.recentRuns[0] ?? null) : latest;

  function openDataset(id: string) {
    setSelected(id);
    setView("overview");
  }

  return (
    <div className="page">
      <header className="masthead">
        <div className="masthead-main">
          <img className="brand-mark" src="/logo.svg" alt="Data Janitor logo" width={48} height={48} />
          <div>
          {view === "overview" ? (
            <>
              <p className="eyebrow">Data Janitor / Dataset-aware proof</p>
              <h1>{dashboard.headline ?? "Public data, cleaned."}</h1>
              <p className="lede">
                {dashboard.lede ??
                  "Any dataset described by a manifest goes through one pipeline, one warehouse, and one dashboard."}
              </p>
            </>
          ) : (
            <>
              <p className="eyebrow">Data Janitor / System introspection</p>
              <h1>How this system works.</h1>
              <p className="lede">
                One manifest-driven pipeline, one Neon store, one Worker API, and one dashboard. The
                numbers below come live from the system.
              </p>
            </>
          )}
          </div>
        </div>
        <div className="stamp">
          {view === "overview" ? (
            <>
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
            </>
          ) : (
            <>
              <p className="label">System snapshot</p>
              <p className="stamp-value">{sys ? fmtDateTime(sys.generatedAt) : "—"}</p>
            </>
          )}
          <p className="label" style={{ marginTop: 12 }}>
            Last pipeline run
          </p>
          <p className="stamp-value">{headerRun ? fmtDateTime(headerRun.finishedAt ?? headerRun.startedAt) : "—"}</p>
          <p className="hint">
            {view === "system" ? "Live from Neon · Worker API" : (dashboard.sourceNote ?? "Source: manifest")}
          </p>
        </div>
      </header>

      <nav className="view-tabs" aria-label="Dashboard views">
        <button type="button" className={view === "overview" ? "active" : ""} onClick={() => setView("overview")}>
          Dataset overview
        </button>
        <button type="button" className={view === "system" ? "active" : ""} onClick={() => setView("system")}>
          System map
        </button>
      </nav>

      {view === "overview" && (
        <>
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
                          <Area type="monotone" dataKey="requests" stroke="#0f6f68" strokeWidth={2} fill="url(#volume)" isAnimationActive={false} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </article>

                {barConfigs.map((bar, barIndex) => {
                  const barQuery = barQueries[barIndex];
                  const barData = barQuery?.data ?? [];
                  return (
                    <article key={`bar-${bar.dimension}-${barIndex}`} className="panel chart-panel">
                      <header className="panel-head">
                        <div>
                          <p className="label">{bar.label}</p>
                          <h2>{bar.title}</h2>
                        </div>
                      </header>
                      {barQuery?.isLoading ? (
                        <p className="hint">Loading…</p>
                      ) : (
                        <div className="chart">
                          <ResponsiveContainer width="100%" height={260}>
                            <BarChart data={barData} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 0 }}>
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
                              <Bar dataKey="requests" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false}>
                                {barData.map((entry, index) => (
                                  <Cell key={entry.value} fill={BAR_COLORS[index % BAR_COLORS.length]} />
                                ))}
                              </Bar>
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>

              <section className="panel-grid">
                {rankingConfigs.map((ranking, rankingIndex) => {
                  const rankingData = rankingQueries[rankingIndex]?.data ?? [];
                  return (
                    <article key={`ranking-${ranking.dimension}-${rankingIndex}`} className="panel wide">
                      <header className="panel-head">
                        <div>
                          <p className="label">{ranking.label}</p>
                          <h2>{ranking.title}</h2>
                        </div>
                        <p className="hint">Share of clean records</p>
                      </header>
                      <table className="table">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>{ranking.itemLabel}</th>
                            <th className="num">Records</th>
                            <th className="num">Share</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rankingData.map((row, index) => (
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
                  );
                })}

                <article className="panel quality">
                  <header className="panel-head">
                    <div>
                      <p className="label">Quality gate</p>
                      <h2>Latest pipeline run</h2>
                    </div>
                    <p className="hint">
                      Source: {info?.sourceUrl ? <a href={info.sourceUrl}>{info.title}</a> : "manifest"} ·{" "}
                      <code>{info?.id ?? "…"}</code>
                    </p>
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
                      {repairs && (
                        <div>
                          <dt>Repaired values</dt>
                          <dd>{repairs}</dd>
                        </div>
                      )}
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
        </>
      )}

      {view === "system" && (
        <>
          {system.isLoading && <section className="panel notice">Reading system state…</section>}
          {system.isError && (
            <section className="panel notice error">
              <h2>System view is not available</h2>
              <p className="hint">Error: {(system.error as Error).message}</p>
            </section>
          )}
          {sys && (
            <>
              <section className="kpi-grid" aria-label="System totals">
                <Kpi label="Datasets" value={NUMBER.format(sys.totals.datasets)} hint="Registered manifests" />
                <Kpi label="Clean records" value={NUMBER.format(sys.totals.records)} hint="All datasets, full history" />
                <Kpi label="Rejected rows" value={NUMBER.format(sys.totals.rejects)} hint="Quarantined with reasons" />
                <Kpi label="Pipeline runs" value={NUMBER.format(sys.totals.runs)} hint="Logged in total" />
              </section>

              <section className="panel">
                <header className="panel-head">
                  <div>
                    <p className="label">Architecture</p>
                    <h2>What happens to a row</h2>
                  </div>
                  <p className="hint">{sys.capabilities.storage}</p>
                </header>
                <ol className="flow-list">
                  {sys.capabilities.flow.map((step, index) => (
                    <li key={step}>
                      <span>{String(index + 1).padStart(2, "0")}</span>
                      {step}
                    </li>
                  ))}
                </ol>
              </section>

              <section className="panel">
                <header className="panel-head">
                  <div>
                    <p className="label">Catalog</p>
                    <h2>Datasets in this system</h2>
                  </div>
                  <p className="hint">Click a dataset to open its dashboard</p>
                </header>
                <div className="dataset-grid">
                  {sys.datasets.map((ds) => (
                    <article key={ds.id} className="dataset-card">
                      <header>
                        <div>
                          <p className="label">
                            {ds.sourceType} · {ds.timezone}
                          </p>
                          <h3>{ds.title}</h3>
                        </div>
                        <button type="button" onClick={() => openDataset(ds.id)}>
                          Open
                        </button>
                      </header>
                      <p className="hint">{ds.description}</p>
                      <p className="ds-source">
                        <code>{ds.id}</code> · {ds.fields.length} fields · {ds.dimensions.length} dimensions
                      </p>
                      <dl className="quality-list">
                        <div>
                          <dt>Clean records</dt>
                          <dd>{NUMBER.format(ds.recordCount)}</dd>
                        </div>
                        {ds.progressPct !== null && ds.expectedRecords !== null && (
                          <div className="progress-row">
                            <dt>Backfill progress</dt>
                            <dd>
                              {ds.progressPct}% of {NUMBER.format(ds.expectedRecords)}
                              <div className="progress-track">
                                <div className="progress-fill" style={{ width: `${ds.progressPct}%` }} />
                              </div>
                            </dd>
                          </div>
                        )}
                        <div>
                          <dt>Recent detail rows</dt>
                          <dd>{NUMBER.format(ds.recentRows)}</dd>
                        </div>
                        <div>
                          <dt>Rejected rows</dt>
                          <dd>{NUMBER.format(ds.rejects)}</dd>
                        </div>
                        <div>
                          <dt>Pipeline runs</dt>
                          <dd>{NUMBER.format(ds.runs)}</dd>
                        </div>
                        <div>
                          <dt>Backfill state</dt>
                          <dd>{ds.state?.backfillDone ? "done" : ds.state ? "running / paused" : "not started"}</dd>
                        </div>
                        {ds.state?.watermark && (
                          <div>
                            <dt>Watermark</dt>
                            <dd>{ds.state.watermark}</dd>
                          </div>
                        )}
                        <div>
                          <dt>Latest run</dt>
                          <dd>
                            {ds.latestRun ? (
                              <span className={`badge ${ds.latestRun.status}`}>{ds.latestRun.status}</span>
                            ) : (
                              "—"
                            )}
                          </dd>
                        </div>
                      </dl>
                      {ds.rejectReasons.length > 0 && (
                        <p className="hint">
                          Reject reasons:{" "}
                          {ds.rejectReasons.map((r) => `${r.reason} (${r.count})`).join(", ")}
                        </p>
                      )}
                      <p className="ds-dims">
                        Dimensions:{" "}
                        {ds.dimensions.length > 0
                          ? ds.dimensions.map((d) => `${d.name} (${d.values})`).join(" · ")
                          : "none"}
                      </p>
                    </article>
                  ))}
                </div>
              </section>

              <section className="panel-grid">
                <article className="panel">
                  <header className="panel-head">
                    <div>
                      <p className="label">Capabilities</p>
                      <h2>What the engine can read</h2>
                    </div>
                  </header>
                  <ul className="cap-list">
                    {sys.capabilities.sources.map((source) => (
                      <li key={source.id}>
                        <strong>{source.label}</strong>
                        <span className="hint">{source.detail}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="cap-title">Field types</p>
                  <div className="chip-row">
                    {sys.capabilities.fieldTypes.map((type) => (
                      <span className="chip" key={type}>
                        {type}
                      </span>
                    ))}
                  </div>
                </article>

                <article className="panel">
                  <header className="panel-head">
                    <div>
                      <p className="label">Capabilities</p>
                      <h2>Cleaning rules and schema</h2>
                    </div>
                  </header>
                  <div className="chip-row">
                    {sys.capabilities.rules.map((rule) => (
                      <span className="chip" key={rule}>
                        {rule}
                      </span>
                    ))}
                  </div>
                  <p className="cap-title">Dataset schemas</p>
                  {sys.datasets.map((ds) => (
                    <details key={ds.id} className="schema-details">
                      <summary>
                        {ds.title} — {ds.fields.length} fields
                      </summary>
                      <table className="table schema-table">
                        <thead>
                          <tr>
                            <th>Field</th>
                            <th>Type</th>
                            <th>Rules</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ds.fields.map((field) => (
                            <tr key={field.target}>
                              <td>
                                <code>{field.target}</code>
                              </td>
                              <td>{field.type}</td>
                              <td>{field.rules.join(", ") || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  ))}
                </article>
              </section>

              <section className="panel">
                <header className="panel-head">
                  <div>
                    <p className="label">Activity</p>
                    <h2>Recent runs across all datasets</h2>
                  </div>
                </header>
                <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Dataset</th>
                      <th>Mode</th>
                      <th>Status</th>
                      <th className="num">Extracted</th>
                      <th className="num">Accepted</th>
                      <th className="num">Rejected</th>
                      <th>Finished</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sys.recentRuns.map((run) => (
                      <tr key={run.batchId}>
                        <td>
                          <code>{run.datasetId ?? run.source}</code>
                        </td>
                        <td>{run.mode}</td>
                        <td>
                          <span className={`badge ${run.status}`}>{run.status}</span>
                        </td>
                        <td className="num">{NUMBER.format(run.rowsExtracted)}</td>
                        <td className="num">{NUMBER.format(run.rowsAccepted)}</td>
                        <td className="num">{NUMBER.format(run.rowsRejected)}</td>
                        <td className="hint">{fmtDateTime(run.finishedAt ?? run.startedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </section>
            </>
          )}
        </>
      )}

      <footer className="footer">
        <p>
          Source: {info?.sourceUrl ? <a href={info.sourceUrl}>{info.title}</a> : "dataset manifest"}. Cleaning
          rules come from <code>datasets/{info?.id ?? "<id>"}.json</code>. Values that fail a rule are nulled
          and counted; rows that fail required checks stay in Postgres with reasons.
        </p>
      </footer>
    </div>
  );
}
