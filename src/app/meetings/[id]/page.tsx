import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { AppHeader } from "@/components/app-header";
import { dateTimeFormat, PLATFORM_LABEL, perYearLabel, usd0, usd2 } from "@/components/format";
import { getMeeting } from "@/lib/meetings";
import { requireFounderPage } from "@/lib/page-session";
import { getSettings } from "@/lib/settings";

const RSVP: Record<string, string> = { accepted: "Accepted", declined: "Declined", tentative: "Maybe", needsAction: "No reply" };

export default function MeetingDetailPage({ params }: PageProps<"/meetings/[id]">) {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <MeetingDetail params={params} />
      </Suspense>
    </main>
  );
}

async function MeetingDetail({ params }: { params: PageProps<"/meetings/[id]">["params"] }) {
  const founder = await requireFounderPage();
  const { id } = await params;
  const [detail, { timezone }] = await Promise.all([getMeeting(Number(id)), getSettings()]);
  if (!detail) notFound();
  const when = dateTimeFormat(timezone);
  const minutes = Math.round((Date.parse(detail.scheduledEnd) - Date.parse(detail.scheduledStart)) / 60_000);

  return (
    <>
      <AppHeader founder={founder} current="/meetings" />
      <p className="crumbs"><Link href="/meetings">Meetings</Link> /</p>
      <h1>{detail.title}</h1>
      <p className="muted">
        {when.format(new Date(detail.scheduledStart))} · {minutes} min · {PLATFORM_LABEL[detail.platform]}
        {detail.organizerEmail && <> · organized by {detail.organizerEmail}</>}
      </p>
      <p className="flags">
        {!detail.observed && <span className="tag" title="Cost from the calendar invite, not measured attendance">scheduled, not observed</span>}
        {detail.estimated && <span className="badge">estimated rates</span>}
        {detail.external && <span className="tag">external</span>}
        {detail.private && <span className="tag">private</span>}
        {detail.botEligible && <span className="tag accent">bot-eligible</span>}
        {detail.cancelled && <span className="tag">cancelled</span>}
      </p>

      <div className="stats">
        <div><span className="stat">{detail.priced ? usd0.format(detail.costScheduled) : "Not priced"}</span><span className="muted">scheduled cost</span></div>
        <div><span className="stat">{detail.attendeeCount}</span><span className="muted">internal people charged</span></div>
        {detail.series && (
          <div>
            <span className="stat"><Link href={`/series/${encodeURIComponent(detail.series.id)}`}>{usd0.format(detail.series.annualRunRate)}</Link></span>
            <span className="muted">per year for this series ({perYearLabel(detail.series.instancesPerYear)})</span>
          </div>
        )}
      </div>

      <section className="card">
        <h2>Breakdown</h2>
        <p className="muted small">Only founders see per-person cost.</p>
        <div className="scroll">
          <table>
            <thead><tr><th>Person</th><th>RSVP</th><th className="num">Minutes</th><th className="num">Rate</th><th className="num">Cost</th></tr></thead>
            <tbody>
              {detail.attendees.map((line) => (
                <tr key={line.email} className={line.internal ? undefined : "inactive"}>
                  <td>{line.name ?? line.email}{!line.internal && <span className="tag">external</span>}</td>
                  <td>{RSVP[line.rsvp] ?? line.rsvp}</td>
                  <td className="num">{line.scheduledMinutes}</td>
                  <td className="num">{line.internal ? `${usd2.format(line.rateSnapshot)}/hr` : "—"}{line.estimated && <span className="badge">estimated</span>}</td>
                  <td className="num">{line.internal ? usd2.format(line.costScheduled) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
