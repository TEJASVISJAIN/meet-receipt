import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { AppHeader, FormStatus } from "@/components/app-header";
import { dateTimeFormat, PLATFORM_LABEL, perYearLabel, usd0, usd2 } from "@/components/format";
import { getMeeting, type MeetingDetail } from "@/lib/meetings";
import { listRoster } from "@/lib/roster";
import { requireFounderPage } from "@/lib/page-session";
import { getSettings } from "@/lib/settings";

const BOT_STATUS: Record<string, string> = {
  scheduled: "Bot scheduled to join a minute before the start",
  joining: "Bot is joining",
  waiting_room: "Bot is in the waiting room, waiting to be admitted",
  in_call: "Bot is in the call, transcribing",
  call_ended: "Call ended; processing",
  done: "Recording finished",
  fatal: "Bot could not join",
  cancelled: "Scheduled bot was cancelled",
};

function recordingSummary(detail: Awaited<ReturnType<typeof getMeeting>> & object): string {
  if (detail.botKickedAtMinute !== null) return `Recording stopped by the team at ${detail.botKickedAtMinute} minutes.`;
  if (detail.botNotAdmitted) return "The bot was not admitted from the waiting room.";
  const excluded = detail.optedOut ? "this meeting is excluded from recording" : detail.seriesOptedOut ? "this series is excluded from recording" : null;
  if (excluded && detail.bot?.status === "scheduled") return `Excluded, but a bot is still scheduled because it couldn't be cancelled. Remove it from the call if it joins.`;
  if (detail.bot && detail.bot.status !== "cancelled") return `${BOT_STATUS[detail.bot.status]}.`;
  if (excluded) return `Not recorded: ${excluded}.`;
  if (!detail.botRulesMet) return "Not recorded: bots join only internal Google Meet calls with three or more people, no outside guests, and not marked private.";
  return "No bot yet. Bots are scheduled for upcoming meetings more than 10 minutes out.";
}

const RSVP: Record<string, string> = { accepted: "Accepted", declined: "Declined", tentative: "Maybe", needsAction: "No reply", notInvited: "Not invited" };



export default function MeetingDetailPage({ params, searchParams }: PageProps<"/meetings/[id]">) {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <MeetingDetail params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function MeetingDetail({ params, searchParams }: { params: PageProps<"/meetings/[id]">["params"]; searchParams: PageProps<"/meetings/[id]">["searchParams"] }) {
  const founder = await requireFounderPage();
  const { id } = await params;
  const { saved, error } = await searchParams;
  const [detail, { timezone }, roster] = await Promise.all([getMeeting(Number(id)), getSettings(), listRoster()]);
  if (!detail) notFound();
  const when = dateTimeFormat(timezone);
  const minutes = Math.round((Date.parse(detail.scheduledEnd) - Date.parse(detail.scheduledStart)) / 60_000);

  return (
    <>
      <AppHeader founder={founder} current="/meetings" />
      <p className="crumbs"><Link href="/meetings">Meetings</Link> /</p>
      <h1>{detail.title}</h1>
      <FormStatus saved={saved} error={error} />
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
        {(detail.optedOut || detail.seriesOptedOut) && <span className="tag">not recorded</span>}
        {detail.botKickedAtMinute !== null && <span className="tag">bot removed at {detail.botKickedAtMinute} min</span>}
        {detail.botNotAdmitted && <span className="tag">bot not admitted</span>}
        {detail.unrecognizedParticipant && <span className="badge" title="Someone in the call isn't on the roster, or was marked an outsider">unrecognized participant</span>}
        {detail.cancelled && <span className="tag">cancelled</span>}
      </p>

      <div className="stats">
        {detail.observed && detail.costActual !== null ? (
          <div><span className="stat">{usd0.format(detail.costActual)}</span><span className="muted">actual cost (scheduled {usd0.format(detail.costScheduled)})</span></div>
        ) : (
          <div><span className="stat">{detail.priced ? usd0.format(detail.costScheduled) : "Not priced"}</span><span className="muted">scheduled cost</span></div>
        )}
        <div><span className="stat">{detail.attendeeCount}</span><span className="muted">internal people charged</span></div>
        {detail.series && (
          <div>
            <span className="stat"><Link href={`/series/${encodeURIComponent(detail.series.id)}`}>{usd0.format(detail.series.annualRunRate)}</Link></span>
            <span className="muted">per year for this series ({perYearLabel(detail.series.instancesPerYear)})</span>
          </div>
        )}
      </div>

      <section className="card">
        <h2>Recording</h2>
        <p>{recordingSummary(detail)}</p>
        {(detail.botRulesMet || detail.optedOut || detail.seriesOptedOut) && (
          <div className="inline-add">
            <form action={`/api/meetings/${detail.id}/opt-out`} method="post">
              <input type="hidden" name="scope" value="meeting" />
              <input type="hidden" name="value" value={detail.optedOut ? "off" : "on"} />
              <button className="link">{detail.optedOut ? "Record this meeting again" : "Don’t record this meeting"}</button>
            </form>
            {detail.series && (
              <form action={`/api/meetings/${detail.id}/opt-out`} method="post">
                <input type="hidden" name="scope" value="series" />
                <input type="hidden" name="value" value={detail.seriesOptedOut ? "off" : "on"} />
                <button className="link">{detail.seriesOptedOut ? "Record this series again" : "Don’t record any meeting in this series"}</button>
              </form>
            )}
          </div>
        )}
      </section>

      {detail.participants.length > 0 && (
        <section className="card">
          <h2>Who was in the call</h2>
          <p className="muted small">Names as they appeared in Google Meet, matched to the roster. Matching a name remembers it for next time.</p>
          <div className="scroll">
            <table>
              <thead><tr><th>Name in the call</th><th className="num">Present</th><th>Matched to</th></tr></thead>
              <tbody>
                {detail.participants.map((participant) => (
                  <tr key={participant.id}>
                    <td>{participant.displayName}</td>
                    <td className="num">{participant.minutes} min</td>
                    <td>
                      {participant.matchStatus === "matched" && <>{participant.personName}{participant.matchMethod === "fuzzy" && <span className="tag" title="Matched by similar name">guessed</span>}</>}
                      {participant.matchStatus === "external" && <span className="tag">outsider</span>}
                      {participant.matchStatus === "unmatched" && (
                        <form action={`/api/participants/${participant.id}`} method="post" className="match-form">
                          <select name="personId" defaultValue="" aria-label={`Who is ${participant.displayName}?`} required>
                            <option value="" disabled>Who is this?</option>
                            {roster.filter((entry) => entry.isInternal && entry.active).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                            <option value="external">Not on the team (outsider)</option>
                          </select>
                          <button className="link">Save</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <TranscriptSection transcript={detail.transcript} timezone={timezone} />

      <section className="card">
        <h2>Breakdown</h2>
        <p className="muted small">Only founders see per-person cost.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Person</th><th>RSVP</th><th className="num">Scheduled</th>{detail.observed && <th className="num">Actual</th>}<th className="num">Rate</th>
                <th className="num">{detail.observed ? "Actual cost" : "Cost"}</th>
              </tr>
            </thead>
            <tbody>
              {detail.attendees.map((line) => (
                <tr key={line.email} className={line.internal ? undefined : "inactive"}>
                  <td>{line.name ?? line.email}{!line.internal && <span className="tag">external</span>}</td>
                  <td>{RSVP[line.rsvp] ?? line.rsvp}</td>
                  <td className="num">{line.scheduledMinutes} min</td>
                  {detail.observed && <td className="num">{line.actualMinutes === null ? "—" : `${line.actualMinutes} min`}</td>}
                  <td className="num">{line.internal ? `${usd2.format(line.rateSnapshot)}/hr` : "—"}{line.estimated && <span className="badge">estimated</span>}</td>
                  <td className="num">{line.internal ? usd2.format(detail.observed && line.costActual !== null ? line.costActual : line.costScheduled) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function clock(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const secondsPart = Math.floor(totalSeconds % 60);
  return `${minutes}:${String(secondsPart).padStart(2, "0")}`;
}

function TranscriptSection({ transcript, timezone }: { transcript: MeetingDetail["transcript"]; timezone: string }) {
  if (transcript.status === "none") return null;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric", year: "numeric" });
  return (
    <section className="card">
      <h2>Transcript</h2>
      {transcript.status === "pending" && <p className="muted">Waiting for Recall to finish the transcript. It is fetched automatically.</p>}
      {transcript.status === "expired" && (
        <p className="muted">Transcript expired on {day.format(new Date(transcript.expiresAt))} and was deleted. Costs, attendance and the meeting facts are kept.</p>
      )}
      {transcript.status === "available" && (
        <>
          <p className="muted small">Visible to founders only. Deleted on {day.format(new Date(transcript.expiresAt))}; the recording is already deleted at Recall.</p>
          <details>
            <summary>Show {transcript.segments.length} lines</summary>
            <ol className="transcript">
              {transcript.segments.map((segment, index) => (
                <li key={index}>
                  <span className="mono muted">{clock(segment.startSeconds)}</span> <strong>{segment.speaker}</strong> {segment.text}
                </li>
              ))}
            </ol>
          </details>
        </>
      )}
    </section>
  );
}
