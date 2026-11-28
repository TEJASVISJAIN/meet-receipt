import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { AppHeader, FormStatus } from "@/components/app-header";
import { RecomputeForm } from "@/components/recompute-form";
import { dateTimeFormat, perYearLabel, usd0 } from "@/components/format";
import { Sparkline } from "@/components/sparkline";
import { Trend } from "@/components/trend";
import { requireFounderPage } from "@/lib/page-session";
import { getSeries } from "@/lib/series";
import { getSettings } from "@/lib/settings";

export default function SeriesDetailPage({ params, searchParams }: PageProps<"/series/[id]">) {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <SeriesDetail params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function SeriesDetail({ params, searchParams }: { params: PageProps<"/series/[id]">["params"]; searchParams: PageProps<"/series/[id]">["searchParams"] }) {
  const founder = await requireFounderPage();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const [detail, { timezone }] = await Promise.all([getSeries(decodeURIComponent(id)), getSettings()]);
  if (!detail) notFound();
  const when = dateTimeFormat(timezone);

  return (
    <>
      <AppHeader founder={founder} current="/series" />
      <FormStatus saved={query.saved} error={query.error} />
      <p className="crumbs"><Link href="/series">Recurring meetings</Link> /</p>
      <h1>{detail.title}</h1>
      <div className="stats">
        <div><span className="stat">{detail.ended ? "Ended" : usd0.format(detail.annualRunRate)}</span><span className="muted">per year</span></div>
        <div><span className="stat">{usd0.format(detail.averageCost)}</span><span className="muted">average per meeting</span></div>
        <div>
          <span className="stat">{perYearLabel(detail.instancesPerYear)}</span>
          <span className="muted">{detail.frequencySource === "observed" ? "estimated from spacing" : "from the repeat rule"}</span>
        </div>
        <div><span className="stat"><Trend trend={detail.trend} /></span><span className="muted">vs previous 30 days</span></div>
      </div>
      <section className="card">
        <h2>Cost per meeting, last 90 days</h2>
        <Sparkline values={detail.costHistory.map((point) => point.cost)} width={640} height={80} label={`Cost per meeting for ${detail.title}`} />
      </section>
      <section className="card">
        <h2>Meetings</h2>
        <div className="scroll">
          <table>
            <thead><tr><th>When</th><th className="num">Cost</th><th className="num">People</th><th>Flags</th></tr></thead>
            <tbody>
              {detail.instances.map((instance) => (
                <tr key={instance.id}>
                  <td className="nowrap"><Link href={`/meetings/${instance.id}`}>{when.format(new Date(instance.scheduledStart))}</Link></td>
                  <td className="num">{instance.priced ? usd0.format(instance.costScheduled) : "—"}</td>
                  <td className="num">{instance.attendeeCount}</td>
                  <td className="flags">
                    {instance.upcoming && <span className="tag accent">upcoming</span>}
                    {!instance.observed && <span className="tag">scheduled</span>}
                    {instance.estimated && <span className="badge">estimated</span>}
                    {!instance.priced && <span className="tag">not priced</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {detail.recurrence && <p className="muted small mono">{detail.recurrence.join(" ")}</p>}
      </section>

      <RecomputeForm action={`/api/series/${encodeURIComponent(detail.id)}/recompute`} scope="series" />
    </>
  );
}
