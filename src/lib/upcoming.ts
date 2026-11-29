import { and, asc, desc, eq, gt, inArray, lt } from "drizzle-orm";
import { db } from "@/db/client";
import { bot, meeting, meetingAttendee, person } from "@/db/schema";
import { getSettings } from "./settings";

const DAY = 86_400_000;
/** Recall only guarantees bots booked at least 10 minutes ahead (same rule as bots.ts). */
const MIN_LEAD_MS = 10 * 60_000;

export type BotOutlook =
  | { kind: "booked"; joinAt: string }
  | { kind: "will_book" }
  | { kind: "no_bot"; reason: string };

export interface UpcomingMeeting {
  id: number;
  title: string;
  scheduledStart: string;
  minutes: number;
  priced: boolean;
  costScheduled: number;
  internalCount: number;
  outsiders: string[];
  bot: BotOutlook;
}

/**
 * The next 14 days, soonest first, each with a plain answer to "will the bot join, and if not, why?".
 * Reasons are checked in the order a founder can act on them, and name what to change.
 */
export async function listUpcoming(now: Date): Promise<UpcomingMeeting[]> {
  const { botMinInternal } = await getSettings();
  const rows = await db
    .select()
    .from(meeting)
    .where(and(eq(meeting.cancelled, false), gt(meeting.scheduledStart, now), lt(meeting.scheduledStart, new Date(now.getTime() + 14 * DAY))))
    .orderBy(asc(meeting.scheduledStart), asc(meeting.id))
    .limit(300);
  if (rows.length === 0) return [];

  const ids = rows.map((row) => row.id);
  const [attendees, bots] = await Promise.all([
    db
      .select({ meetingId: meetingAttendee.meetingId, email: meetingAttendee.email, rsvp: meetingAttendee.rsvp, isInternal: meetingAttendee.isInternal, active: person.active })
      .from(meetingAttendee)
      .leftJoin(person, eq(person.id, meetingAttendee.personId))
      .where(inArray(meetingAttendee.meetingId, ids)),
    db.select().from(bot).where(inArray(bot.meetingId, ids)).orderBy(desc(bot.id)),
  ]);
  const recallConnected = Boolean(process.env.RECALL_API_KEY && process.env.RECALL_WEBHOOK_SECRET);

  return rows.map((row) => {
    const lines = attendees.filter((line) => line.meetingId === row.id);
    // Same counting as the bot rule: internal, active, and not declined.
    const internalCount = lines.filter((line) => line.isInternal && line.active !== false && line.rsvp !== "declined").length;
    const outsiders = lines.filter((line) => !line.isInternal).map((line) => line.email);
    const latest = bots.find((entry) => entry.meetingId === row.id);
    return {
      id: row.id,
      title: row.title,
      scheduledStart: row.scheduledStart.toISOString(),
      minutes: Math.round((row.scheduledEnd.getTime() - row.scheduledStart.getTime()) / 60_000),
      priced: row.isPriced,
      costScheduled: row.costScheduled,
      internalCount,
      outsiders,
      bot: outlook(row, { internalCount, outsiders, latest, botMinInternal, recallConnected, now }),
    };
  });
}

function outlook(
  row: typeof meeting.$inferSelect,
  context: { internalCount: number; outsiders: string[]; latest: typeof bot.$inferSelect | undefined; botMinInternal: number; recallConnected: boolean; now: Date },
): BotOutlook {
  const { latest } = context;
  if (latest && latest.status === "scheduled") return { kind: "booked", joinAt: latest.joinAt.toISOString() };
  if (row.platform !== "meet") return { kind: "no_bot", reason: "No Google Meet link on the invite" };
  if (row.isPrivate) return { kind: "no_bot", reason: "Marked private in the calendar" };
  if (row.optedOut) return { kind: "no_bot", reason: "Recording turned off for this meeting" };
  if (row.seriesOptedOut) return { kind: "no_bot", reason: "Recording turned off for this series" };
  if (context.outsiders.length > 0) {
    const shown = context.outsiders.slice(0, 2).join(", ");
    const more = context.outsiders.length > 2 ? ` and ${context.outsiders.length - 2} more` : "";
    return { kind: "no_bot", reason: `Outside guest: ${shown}${more}. If they're a colleague, add them on People & rates as internal` };
  }
  if (context.internalCount < context.botMinInternal) {
    const people = context.internalCount === 1 ? "person" : "people";
    return { kind: "no_bot", reason: `Only ${context.internalCount} internal ${people}; the bot needs ${context.botMinInternal}` };
  }
  if (!context.recallConnected) return { kind: "no_bot", reason: "Recall isn't connected yet" };
  if (row.scheduledStart.getTime() - context.now.getTime() < MIN_LEAD_MS) {
    return { kind: "no_bot", reason: "Starts in under 10 minutes, too late to book a bot" };
  }
  // Eligible and not booked yet: the next calendar sync (every 15 minutes) books it.
  return { kind: "will_book" };
}
