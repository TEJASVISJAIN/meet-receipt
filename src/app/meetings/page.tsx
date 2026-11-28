import Link from "next/link";
import { Suspense } from "react";
import { AppHeader } from "@/components/app-header";
import { listMeetings, type MeetingListItem } from "@/lib/meetings";
import { requireFounderPage } from "@/lib/page-session";
import { listRoster } from "@/lib/roster";
import { getSettings } from "@/lib/settings";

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
          <p className="muted">No priced meetings yet. Once the calendar connection in SETUP.md step 4 is done, the cron imports the last 90 days.</p>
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

function Flags({ row }: { row: MeetingListItem }) {
  return (
    <span className="flags">
      {!row.observed && <span className="tag" title="Cost from the calendar invite, not measured attendance">scheduled</span>}
      {row.estimated && <span className="badge" title="Includes someone without a rate band, priced at the median">estimated</span>}
      {row.external && <span className="tag">external</span>}
      {row.private && <span className="tag">private</span>}
      {row.unrecognizedParticipant && <span className="badge" title="Someone in the call isn't on the roster">unrecognized</span>}
      {row.botEligible && <span className="tag accent" title="Three or more internal people on Google Meet, no outsiders">bot-eligible</span>}
    </span>
  );
}
