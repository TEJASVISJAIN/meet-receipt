import Link from "next/link";
import { Suspense } from "react";
import { AppHeader, FormStatus } from "@/components/app-header";
import { usd0 } from "@/components/format";
import { homeSummary } from "@/lib/home";
import { requireFounderPage } from "@/lib/page-session";

export default function HomePage({ searchParams }: PageProps<"/">) {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <Home searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Home({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const founder = await requireFounderPage();
  const [summary, query] = await Promise.all([homeSummary(new Date()), searchParams]);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: summary.timezone, weekday: "short", month: "short", day: "numeric" });
  const { unmatchedNames, unassignedPeople, notInSlack } = summary.todos;
  const todoCount = unmatchedNames.length + unassignedPeople.length + notInSlack.length;

  return (
    <>
      <AppHeader founder={founder} current="/" />
      <FormStatus saved={query.saved} error={query.error} />
      <h1>This week</h1>
      <section className="card">
        <p className="total">
          {usd0.format(summary.spentSoFar)} <span className="muted">in meetings since {day.format(new Date(summary.weekStart))}, across {summary.meetingsSoFar} priced meetings</span>
        </p>
        <p className="muted small">
          {summary.recordedSoFar} recorded (actual attendance), the rest from calendars.{" "}
          {summary.meetingsAhead === 0
            ? "Nothing else is booked for the rest of the week."
            : `Another ${usd0.format(summary.bookedAhead)} is booked across ${summary.meetingsAhead} ${summary.meetingsAhead === 1 ? "meeting" : "meetings"} for the rest of the week.`}
        </p>
        {summary.topMeetings.length === 0 ? (
          <p className="muted">No priced meetings yet this week.</p>
        ) : (
          <ol className="plain">
            {summary.topMeetings.map((row) => (
              <li key={row.id}>
                <Link href={`/meetings/${row.id}`}>{row.title}</Link> <span className="muted">· {day.format(new Date(row.start))} ·</span> <strong>{usd0.format(row.cost)}</strong>
                {!row.observed && <span className="tag">scheduled</span>}
              </li>
            ))}
          </ol>
        )}
        <p className="small"><Link href="/meetings">All meetings</Link> · <Link href="/series">Recurring series</Link></p>
      </section>

      <h2>To-dos {todoCount > 0 && <span className="tag accent">{todoCount}</span>}</h2>
      {todoCount === 0 && <section className="card"><p className="muted">Nothing to fix. Every name is matched, everyone has a band and is linked to Slack.</p></section>}

      {unmatchedNames.length > 0 && (
        <section className="card">
          <h3>Names from calls that match nobody</h3>
          <p className="muted small">Matching a name re-prices that meeting and is remembered for every future call.</p>
          <ul className="plain">
            {unmatchedNames.map((row) => (
              <li key={row.id}>
                <form action={`/api/participants/${row.id}`} method="post" className="inline">
                  <input type="hidden" name="back" value="/" />
                  <strong>{row.displayName}</strong> <span className="muted">
                    in <Link href={`/meetings/${row.meetingId}`}>{row.meetingTitle}</Link>, {day.format(new Date(row.scheduledStart))}
                    {row.meetingCount > 1 && ` and ${row.meetingCount - 1} earlier ${row.meetingCount === 2 ? "meeting" : "meetings"}`}
                  </span>{" "}
                  <select name="personId" aria-label={`Who is ${row.displayName}?`} defaultValue="" required>
                    <option value="" disabled>Who is this?</option>
                    {summary.people.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                    <option value="external">Someone outside the company</option>
                  </select>{" "}
                  <button className="button small">Match</button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      {unassignedPeople.length > 0 && (
        <section className="card">
          <h3>People without a rate band</h3>
          <p className="muted small">They&apos;re priced at the median band until set. Upcoming meetings pick up the band; past meetings keep their rate unless you recompute them.</p>
          {summary.bands.length === 0 ? (
            <p className="muted">Create a rate band on <Link href="/people">People &amp; rates</Link> first.</p>
          ) : (
            <ul className="plain">
              {unassignedPeople.map((entry) => (
                <li key={entry.id}>
                  <form action={`/api/people/${entry.id}/band`} method="post" className="inline">
                    <input type="hidden" name="back" value="/" />
                    <strong>{entry.name}</strong> <span className="muted">{entry.email}</span>{" "}
                    <select name="rateBandId" aria-label={`Rate band for ${entry.name}`} defaultValue="" required>
                      <option value="" disabled>Choose a band</option>
                      {summary.bands.map((band) => <option key={band.id} value={band.id}>{band.name} · {usd0.format(band.hourlyRate)}/hr</option>)}
                    </select>{" "}
                    <button className="button small">Set band</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {notInSlack.length > 0 && (
        <section className="card">
          <h3>People not linked to Slack</h3>
          <p className="muted small">They get no alerts or receipts. Usually their Slack profile uses a different email; enter it to link them.</p>
          <ul className="plain">
            {notInSlack.map((entry) => (
              <li key={entry.id}>
                <form action={`/api/people/${entry.id}/slack`} method="post" className="inline">
                  <input type="hidden" name="back" value="/" />
                  <strong>{entry.name}</strong> <span className="muted">{entry.email}</span>{" "}
                  <input name="slackEmail" type="email" placeholder="Email on their Slack profile" aria-label={`Slack email for ${entry.name}`} required />{" "}
                  <button className="button small">Link</button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
