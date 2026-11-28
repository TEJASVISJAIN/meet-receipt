/**
 * Dev only: fills the local database with a realistic 12 weeks of meetings by running the real
 * calendar sync against the fake calendar. Usage: pnpm seed:demo
 */
import { fakes, installFakeAdapters } from "@/adapters/fakes";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { syncCalendars } from "@/lib/calendar-sync";
import { and, isNotNull, notLike } from "drizzle-orm";
import { db } from "@/db/client";
import { person } from "@/db/schema";
import { addPerson, createRateBand, listRateBands, listRoster } from "@/lib/roster";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("Refusing to seed: DATABASE_URL is not a local database.");
  process.exit(1);
}
const domain = process.env.GOOGLE_WORKSPACE_DOMAIN;
if (!domain) {
  console.error("Set GOOGLE_WORKSPACE_DOMAIN in .env.local first.");
  process.exit(1);
}

const TEAM = [
  ["Priya Shah", "Founder"],
  ["Arjun Mehta", "Lead"],
  ["Neha Rao", "Lead"],
  ["Rohan Iyer", "Engineer"],
  ["Kavya Nair", "Engineer"],
  ["Vikram Das", "Engineer"],
  ["Meera Joshi", "Designer"],
  ["Sanjay Pillai", ""],
] as const;
const BANDS: [string, number][] = [["Engineer", 60], ["Designer", 55], ["Lead", 90], ["Founder", 150]];
const email = (name: string) => `${name.toLowerCase().replace(" ", ".")}.demo@${domain}`;
const everyone = TEAM.map(([name]) => email(name));

const DAY = 86_400_000;
const at = (date: Date, hourUtc: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hourUtc)).toISOString();

function event(id: string, summary: string, start: string, minutes: number, invitees: string[], extra: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent {
  return {
    id,
    iCalUID: `${extra.recurringEventId ?? id}@demo`,
    status: "confirmed",
    summary,
    start: { dateTime: start },
    end: { dateTime: new Date(Date.parse(start) + minutes * 60_000).toISOString() },
    organizer: { email: invitees[0] },
    attendees: invitees.map((address) => ({ email: address, responseStatus: address === everyone[5] && invitees.length > 6 ? "declined" : "accepted" })),
    hangoutLink: `https://meet.google.com/demo-${id.slice(-6)}`,
    conferenceData: { conferenceSolution: { key: { type: "hangoutsMeet" } } },
    ...extra,
  };
}

async function main() {
  installFakeAdapters();

  const existingBands = new Set((await listRateBands()).map((band) => band.name));
  for (const [name, hourlyRate] of BANDS) if (!existingBands.has(name)) await createRateBand({ name, hourlyRate });
  const bandId = new Map((await listRateBands()).map((band) => [band.name, band.id]));
  const onRoster = new Set((await listRoster()).map((entry) => entry.email));
  for (const [name, band] of TEAM) {
    if (!onRoster.has(email(name))) await addPerson({ email: email(name), name, aliases: [], rateBandId: band ? bandId.get(band)! : null, isInternal: true });
  }

  const today = new Date();
  const events: GoogleCalendarEvent[] = [];
  for (let offset = -84; offset <= 10; offset++) {
    const day = new Date(today.getTime() + offset * DAY);
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const key = day.toISOString().slice(0, 10).replaceAll("-", "");
    // Standup grows from 5 to 8 people halfway through the quarter.
    const standup = offset < -42 ? everyone.slice(0, 5) : everyone;
    events.push(event(`standup_${key}`, "Daily standup", at(day, 4), 15, standup, { recurringEventId: "standup", originalStartTime: { dateTime: at(day, 4) } }));
    if (weekday === 4) {
      events.push(event(`planning_${key}`, "Thursday planning review", at(day, 9), 90, everyone.slice(0, 7), { recurringEventId: "planning", originalStartTime: { dateTime: at(day, 9) } }));
    }
    if (weekday === 1) {
      events.push(event(`oneonone_${key}`, "Priya / Arjun 1:1", at(day, 6), 30, [everyone[0], everyone[1]], { recurringEventId: "oneonone", originalStartTime: { dateTime: at(day, 6) } }));
      events.push(event(`design_${key}`, "Design crit", at(day, 10), 60, [everyone[6], everyone[2], everyone[3], everyone[4]], { recurringEventId: "design", originalStartTime: { dateTime: at(day, 10) } }));
    }
    if (weekday === 3 && Math.floor(offset / 7) % 2 === 0) {
      events.push(event(`customer_${key}`, "Customer onboarding call", at(day, 11), 45, [everyone[1], everyone[3], "buyer@customer.example"]));
    }
    if (weekday === 5 && day.getUTCDate() <= 7) {
      events.push(event(`allhands_${key}`, "Monthly all-hands", at(day, 8), 60, everyone, { location: "https://acme.zoom.us/j/555", hangoutLink: undefined, conferenceData: undefined }));
    }
  }
  const rules: Record<string, string> = {
    standup: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    planning: "FREQ=WEEKLY;BYDAY=TH",
    oneonone: "FREQ=WEEKLY;BYDAY=MO",
    design: "FREQ=WEEKLY;BYDAY=MO",
  };
  for (const [seriesId, rrule] of Object.entries(rules)) {
    const first = events.find((item) => item.recurringEventId === seriesId)!;
    fakes.calendar.masters.set(seriesId, { ...first, id: seriesId, recurringEventId: undefined, originalStartTime: undefined, recurrence: [`RRULE:${rrule}`] });
  }
  for (const item of events) fakes.calendar.addEvent(item, (item.attendees ?? []).map((attendee) => attendee.email!).filter((address) => everyone.includes(address)));

  const result = await syncCalendars();
  // Only demo calendars count as synced, so real people still get their 90-day backfill later.
  await db.update(person).set({ calendarSyncedAt: null }).where(and(notLike(person.email, "%.demo@%"), isNotNull(person.calendarSyncedAt)));
  console.log(`Seeded demo data: ${result.meetingsUpserted} meetings from ${result.calendarsPolled} calendars. Open /meetings.`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
