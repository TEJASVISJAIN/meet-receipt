import Link from "next/link";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { perYearLabel, usd0 } from "@/components/format";
import { Sparkline } from "@/components/sparkline";
import { Trend } from "@/components/trend";
import { requireFounderPage } from "@/lib/page-session";
import { listSeries } from "@/lib/series";

export default function SeriesPage() {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <SeriesList />
      </Suspense>
    </main>
  );
}

async function SeriesList() {
  const founder = await requireFounderPage();
  const rows = await listSeries();
  const active = rows.filter((row) => !row.ended);
  const total = active.reduce((sum, row) => sum + row.annualRunRate, 0);

  return (
    <>
      <AppHeader founder={founder} current="/series" />
      <h1>Recurring meetings</h1>
      <p className="muted">
        What each standing meeting costs per year at its recent average: average cost per meeting over the last 90 days × meetings per year from the
        calendar&rsquo;s repeat rule. The trend compares the last 30 days with the 30 before.
      </p>
      {rows.length === 0 ? (
        <section className="card"><p className="muted">No recurring meetings with two or more internal people yet.</p></section>
      ) : (
        <section className="card">
          <p className="total">
            {usd0.format(total)} <span className="muted">per year across {active.length} active series</span>
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr><th>Series</th><th className="num">Per year</th><th className="num">Avg / meeting</th><th className="num">Frequency</th><th>Trend</th><th>Last 90 days</th></tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className={row.ended ? "inactive" : undefined}>
                    <td><Link href={`/series/${encodeURIComponent(row.id)}`}>{row.title}</Link>{row.ended && <span className="tag">ended</span>}</td>
                    <td className="num strong">{row.ended ? "—" : usd0.format(row.annualRunRate)}</td>
                    <td className="num">{usd0.format(row.averageCost)}</td>
                    <td className="num" title={row.frequencySource === "observed" ? "Estimated from spacing between meetings; the repeat rule could not be read" : undefined}>
                      {perYearLabel(row.instancesPerYear)}{row.frequencySource === "observed" && " *"}
                    </td>
                    <td><Trend trend={row.trend} /></td>
                    <td><Sparkline values={row.costHistory.map((point) => point.cost)} label={`Cost per meeting for ${row.title}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.some((row) => row.frequencySource === "observed") && <p className="muted small">* Estimated from the spacing between meetings.</p>}
        </section>
      )}
    </>
  );
}
