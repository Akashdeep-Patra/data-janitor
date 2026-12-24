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
  fetchBoroughs,
  fetchDaily,
  fetchOverview,
  fetchRuns,
  fetchTopProblems,
} from "./api";

const NUMBER = new Intl.NumberFormat("en-US");
const COMPACT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const BAR_COLORS = ["#0f6f68", "#2c8c82", "#c96a2b", "#8a6d3b", "#5f6b7a", "#9a8f7a"];

function fmtDay(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function fmtDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function shortDay(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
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
  const overview = useQuery({ queryKey: ["overview"], queryFn: fetchOverview });
  const daily = useQuery({ queryKey: ["daily", 60], queryFn: () => fetchDaily(60) });
  const boroughs = useQuery({ queryKey: ["boroughs"], queryFn: fetchBoroughs });
  const problems = useQuery({
    queryKey: ["top-problems", 10],
    queryFn: () => fetchTopProblems(10),
  });
  const runs = useQuery({ queryKey: ["runs", 8], queryFn: () => fetchRuns(8) });

  const latest = overview.data?.latestRun ?? null;

  return (
    <div className="page">
      <header className="masthead">
        <div>
          <p className="eyebrow">Data Janitor / Proof 01</p>
          <h1>NYC 311 service requests, cleaned.</h1>
          <p className="lede">
            One messy public export, a script with explicit rules, and a small warehouse the
            dashboard can trust.
          </p>
        </div>
        <div className="stamp">
          <p className="label">Last pipeline run</p>
          <p className="stamp-value">{latest ? fmtDateTime(latest.finishedAt) : "—"}</p>
          <p className="hint">Source: NYC Open Data · 2020 to present</p>
        </div>
      </header>

      {overview.isLoading && <section className="panel notice">Loading the warehouse…</section>}

      {overview.isError && (
        <section className="panel notice error">
          <h2>The API is not connected yet</h2>
          <p>
            Start the Worker with a Neon connection string, load data with the
            pipeline, then reload this page.
          </p>
          <p className="hint">Error: {(overview.error as Error).message}</p>
        </section>
      )}

      {overview.isSuccess && overview.data.totalRequests === 0 && (
        <section className="panel notice">
          <h2>No cleaned rows yet</h2>
          <p>
            Run <code>pnpm pipeline -- --backfill</code> and reload.
          </p>
        </section>
      )}

      {overview.isSuccess && overview.data.totalRequests > 0 && (
        <>
          <section className="kpi-grid" aria-label="Key numbers">
            <Kpi
              label="Clean requests"
              value={NUMBER.format(overview.data.totalRequests)}
              hint="Rows cleaned across the full history"
            />
            <Kpi
              label="Date span"
              value={`${fmtDay(overview.data.firstRequestAt)} – ${fmtDay(overview.data.lastRequestAt)}`}
              hint="Created date range in the full history"
            />
            <Kpi
              label="Agencies"
              value={NUMBER.format(overview.data.agencies)}
              hint="Distinct responding agencies"
            />
            <Kpi
              label="Problem types"
              value={NUMBER.format(overview.data.problems)}
              hint="Normalized uppercase categories"
            />
          </section>

          <section className="panel-grid">
            <article className="panel chart-panel wide">
              <header className="panel-head">
                <div>
                  <p className="label">Volume</p>
                  <h2>Requests created per day</h2>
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
                      <Area
                        type="monotone"
                        dataKey="requests"
                        stroke="#0f6f68"
                        strokeWidth={2}
                        fill="url(#volume)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>

            <article className="panel chart-panel">
              <header className="panel-head">
                <div>
                  <p className="label">Geography</p>
                  <h2>Requests by borough</h2>
                </div>
              </header>
              {boroughs.isLoading ? (
                <p className="hint">Loading…</p>
              ) : (
                <div className="chart">
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart
                      data={boroughs.data ?? []}
                      layout="vertical"
                      margin={{ top: 4, right: 16, left: 4, bottom: 0 }}
                    >
                      <CartesianGrid stroke="#e3dccd" strokeDasharray="3 3" horizontal={false} />
                      <XAxis type="number" hide />
                      <YAxis
                        type="category"
                        dataKey="borough"
                        width={96}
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
                        {(boroughs.data ?? []).map((entry, index) => (
                          <Cell key={entry.borough} fill={BAR_COLORS[index % BAR_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </article>
          </section>

          <section className="panel-grid">
            <article className="panel wide">
              <header className="panel-head">
                <div>
                  <p className="label">Ranking</p>
                  <h2>Top problem types</h2>
                </div>
                <p className="hint">Share of clean requests</p>
              </header>
              <table className="table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Problem</th>
                    <th className="num">Requests</th>
                    <th className="num">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {(problems.data ?? []).map((row, index) => (
                    <tr key={row.problem}>
                      <td className="hint">{String(index + 1).padStart(2, "0")}</td>
                      <td>{row.problem}</td>
                      <td className="num">{NUMBER.format(row.requests)}</td>
                      <td className="num">
                        {percent(row.requests, overview.data.totalRequests)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </article>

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
          <a href="https://data.cityofnewyork.us/Social-Services/311-Service-Requests-from-2020-to-Present/erm2-nwe9">
            NYC Open Data 311 Service Requests (2020–present)
          </a>
          . Placeholder values are nulled, categories are normalized, and rejects stay in
          Postgres with reasons.
        </p>
      </footer>
    </div>
  );
}
