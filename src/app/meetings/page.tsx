import Link from "next/link";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { listMeetings, type MeetingListItem } from "@/lib/meetings";
import { requireFounderPage } from "@/lib/page-session";
import { listRoster } from "@/lib/roster";
import { getSettings } from "@/lib/settings";
import { listUpcoming } from "@/lib/upcoming";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const PLATFORM: Record<string, string> = { meet: "Meet", zoom: "Zoom", other: "Other", none: "No link" };

export default function MeetingsPage({ searchParams }: PageProps<"/meetings">) {
  return (
    <main className="wide">
      <Suspense fallback={<p className="eyebrow">Meet Receipt</p>}>
        <Meetings searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Meetings({ searchParams }: { searchParams: PageProps<"/meetings">["searchParams"] }) {
  const founder = await requireFounderPage();
  const params = await searchParams;
  if (params.view === "upcoming") return <Upcoming founder={founder} />;
  const sort = params.sort === "date" ? "date" : "cost";
  const personEmail = typeof params.person === "string" && params.person ? params.person : undefined;
  const [rows, roster, { timezone }] = await Promise.all([listMeetings({ sort, personEmail }), listRoster(), getSettings()]);

  const total = rows.reduce((sum, row) => sum + row.cost, 0);
  const when = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const sortLink = (value: string) => `/meetings?${new URLSearchParams({ sort: value, ...(personEmail ? { person: personEmail } : {}) })}`;

  return (
    <>
      <AppHeader founder={founder} current="/meetings" />
      <h1>Meetings</h1>
      <ViewTabs current="all" />
      <p className="muted">
        Every calendar event with two or more internal people, priced from rate bands. Recorded meetings use who actually attended; costs marked{" "}
        <span className="tag">scheduled</span> come from the calendar invite.
      </p>

      <form className="filters" method="get" action="/meetings">
        <input type="hidden" name="sort" value={sort} />
        <label>
          Person{" "}
          <select name="person" defaultValue={personEmail ?? ""}>
            <option value="">Everyone</option>
            {roster.filter((entry) => entry.isInternal).map((entry) => (
              <option key={entry.id} value={entry.email}>{entry.name}</option>
            ))}
          </select>
        </label>
        <button className="link">Filter</button>
        <span className="muted">
          Sort: {sort === "cost" ? <strong>cost</strong> : <Link href={sortLink("cost")}>cost</Link>} ·{" "}
          {sort === "date" ? <strong>date</strong> : <Link href={sortLink("date")}>date</Link>}
        </span>
      </form>

      {rows.length === 0 ? (
        <section className="card">
          <p className="muted">No priced meetings yet. A meeting is priced once it has two or more internal people: add colleagues on <Link href="/people">People &amp; rates</Link> and mark them internal.</p>
        </section>
      ) : (
        <section className="card">
          <p className="total">
            {usd.format(total)} <span className="muted">across {rows.length} meetings{rows.length === 500 ? " (first 500)" : ""}</span>
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr><th>When</th><th>Meeting</th><th className="num">Cost</th><th className="num">People</th><th>Platform</th><th>Flags</th></tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="nowrap">{when.format(new Date(row.scheduledStart))}</td>
                    <td><Link href={`/meetings/${row.id}`}>{row.title}</Link></td>
                    <td className="num">{usd.format(row.cost)}</td>
                    <td className="num">{row.attendeeCount}</td>
                    <td>{PLATFORM[row.platform]}</td>
                    <td><Flags row={row} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

function ViewTabs({ current }: { current: "all" | "upcoming" }) {
  return (
    <nav className="tabs" aria-label="Meeting views">
      <Link href="/meetings?view=upcoming" aria-current={current === "upcoming" ? "page" : undefined}>Upcoming</Link>
      <Link href="/meetings" aria-current={current === "all" ? "page" : undefined}>All meetings</Link>
    </nav>
  );
}

/** The next 14 days, soonest first: will the bot join, and if not, what to change. */
async function Upcoming({ founder }: { founder: string }) {
  const [rows, { timezone }] = await Promise.all([listUpcoming(new Date()), getSettings()]);
  const when = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
  const booked = rows.filter((row) => row.bot.kind !== "no_bot").length;

  return (
    <>
      <AppHeader founder={founder} current="/meetings" />
      <h1>Meetings</h1>
      <ViewTabs current="upcoming" />
      <p className="muted">
        Everything on connected calendars in the next 14 days, soonest first. {rows.length > 0 && `${booked} of ${rows.length} will get a recording bot.`} Calendars are re-read every 15 minutes.
      </p>
      {rows.length === 0 ? (
        <section className="card">
          <p className="muted">Nothing in the next 14 days. New invites show up here within 15 minutes of reaching a connected calendar.</p>
        </section>
      ) : (
        <ol className="upcoming">
          {rows.map((row) => (
            <li key={row.id} className={`upcoming-item ${row.bot.kind}`}>
              <div className="upcoming-when">
                <span>{when.format(new Date(row.scheduledStart))}</span>
                <span className="muted small">{row.minutes} min</span>
              </div>
              <div className="upcoming-what">
                <Link href={`/meetings/${row.id}`}>{row.title}</Link>
                <span className="muted small">
                  {row.internalCount} internal{row.outsiders.length > 0 && `, ${row.outsiders.length} outside`}
                  {row.priced ? `, ${usd.format(row.costScheduled)} scheduled` : ", not priced"}
                </span>
              </div>
              <div className="upcoming-bot">
                {row.bot.kind === "booked" && <><strong>Bot booked</strong><span className="muted small">joins at {time.format(new Date(row.bot.joinAt))}; admit it when it asks</span></>}
                {row.bot.kind === "will_book" && <><strong>Bot will be booked</strong><span className="muted small">on the next calendar sync</span></>}
                {row.bot.kind === "no_bot" && <><strong>No bot</strong><span className="muted small">{row.bot.reason}</span></>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function Flags({ row }: { row: MeetingListItem }) {
  return (
    <span className="flags">
      {!row.observed && <span className="tag" title="Cost from the calendar invite, not measured attendance">scheduled</span>}
      {row.estimated && <span className="badge" title="Includes someone without a rate band, priced at the median">estimated</span>}
      {row.external && <span className="tag">external</span>}
      {row.private && <span className="tag">private</span>}
      {row.unrecognizedParticipant && <span className="badge" title="Someone in the call isn't on the roster">unrecognized</span>}
      {row.botEligible && <span className="tag accent" title="Enough internal people on Google Meet, no outsiders">bot-eligible</span>}
    </span>
  );
}
