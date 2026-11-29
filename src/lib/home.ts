import { and, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, rateBand } from "@/db/schema";
import { nameTokens } from "./name-match";
import { calendarAccessMode, listCalendarConnections } from "./calendar-access";
import { listRoster } from "./roster";
import { getSettings } from "./settings";
import { listTodos } from "./todos";
import { addDays, zonedParts, zonedTimeToUtc } from "./zoned-time";

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const effectiveCost = (row: typeof meeting.$inferSelect) => (row.observed && row.costActual !== null ? row.costActual : row.costScheduled);

/** Monday 00:00 of the current week, and the Monday after, in the org's timezone. */
export function currentWeek(now: Date, timezone: string) {
  const today = zonedParts(now, timezone);
  const monday = addDays(today.year, today.month, today.day, -WEEKDAYS.indexOf(today.weekday));
  const next = addDays(monday.year, monday.month, monday.day, 7);
  return { start: zonedTimeToUtc(monday.year, monday.month, monday.day, 0, 0, timezone), end: zonedTimeToUtc(next.year, next.month, next.day, 0, 0, timezone) };
}

/**
 * One to-do per distinct name: matching it once matches it in every meeting it appeared in. Rows come
 * newest first, so the kept row points at the latest meeting.
 */
function groupByName<T extends { displayName: string }>(rows: T[]): (T & { meetingCount: number })[] {
  const groups = new Map<string, T & { meetingCount: number }>();
  for (const row of rows) {
    const key = nameTokens(row.displayName).join(" ");
    const known = groups.get(key);
    if (known) known.meetingCount += 1;
    else groups.set(key, { ...row, meetingCount: 1 });
  }
  return [...groups.values()];
}

/** Everything the Home page shows: this week so far, what's still booked, and the founder's to-dos. */
export async function homeSummary(now: Date) {
  const { timezone } = await getSettings();
  const week = currentWeek(now, timezone);
  const rows = await db
    .select()
    .from(meeting)
    .where(and(eq(meeting.isPriced, true), eq(meeting.cancelled, false), gte(meeting.scheduledStart, week.start), lt(meeting.scheduledStart, week.end)));
  const sofar = rows.filter((row) => row.scheduledStart <= now);
  const ahead = rows.filter((row) => row.scheduledStart > now);
  const [todos, roster, bands, connections] = await Promise.all([
    listTodos(),
    listRoster(),
    db.select({ id: rateBand.id, name: rateBand.name, hourlyRate: rateBand.hourlyRate }).from(rateBand).orderBy(rateBand.hourlyRate),
    calendarAccessMode() === "connected" ? listCalendarConnections() : Promise.resolve(null),
  ]);

  return {
    timezone,
    /** Connected calendars, in CALENDAR_ACCESS=connected mode; null with Workspace delegation. */
    calendars: connections,
    weekStart: week.start.toISOString(),
    spentSoFar: Math.round(sofar.reduce((sum, row) => sum + effectiveCost(row), 0) * 100) / 100,
    meetingsSoFar: sofar.length,
    recordedSoFar: sofar.filter((row) => row.observed).length,
    bookedAhead: Math.round(ahead.reduce((sum, row) => sum + row.costScheduled, 0) * 100) / 100,
    meetingsAhead: ahead.length,
    topMeetings: [...sofar]
      .sort((a, b) => effectiveCost(b) - effectiveCost(a))
      .slice(0, 5)
      .map((row) => ({ id: row.id, title: row.title, start: row.scheduledStart.toISOString(), cost: effectiveCost(row), observed: row.observed })),
    todos: { ...todos, unmatchedNames: groupByName(todos.unmatchedNames) },
    people: roster.filter((entry) => entry.active && entry.isInternal).map(({ id, name }) => ({ id, name })),
    bands,
  };
}
