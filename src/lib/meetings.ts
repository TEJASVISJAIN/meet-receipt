import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, meetingAttendee } from "@/db/schema";

export type MeetingSort = "cost" | "date";

export interface MeetingListOptions {
  sort?: MeetingSort;
  /** Only meetings this person was charged for. */
  personEmail?: string;
  /** Include unpriced meetings (diagnostics); priced only by default. */
  includeUnpriced?: boolean;
}

export async function listMeetings({ sort = "cost", personEmail, includeUnpriced = false }: MeetingListOptions = {}) {
  const filters = [eq(meeting.cancelled, false)];
  if (!includeUnpriced) filters.push(eq(meeting.isPriced, true));
  if (personEmail) {
    filters.push(
      inArray(
        meeting.id,
        db
          .select({ id: meetingAttendee.meetingId })
          .from(meetingAttendee)
          .where(and(eq(meetingAttendee.email, personEmail.toLowerCase()), sql`${meetingAttendee.scheduledMinutes} > 0`)),
      ),
    );
  }
  const rows = await db
    .select()
    .from(meeting)
    .where(and(...filters))
    .orderBy(...(sort === "cost" ? [desc(meeting.costScheduled), desc(meeting.scheduledStart)] : [desc(meeting.scheduledStart)]), asc(meeting.id))
    .limit(500);

  const attendees = rows.length
    ? await db.select().from(meetingAttendee).where(inArray(meetingAttendee.meetingId, rows.map((row) => row.id))).orderBy(desc(meetingAttendee.costScheduled), asc(meetingAttendee.email))
    : [];

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    seriesId: row.seriesId,
    organizerEmail: row.organizerEmail,
    scheduledStart: row.scheduledStart.toISOString(),
    scheduledEnd: row.scheduledEnd.toISOString(),
    platform: row.platform,
    priced: row.isPriced,
    external: row.isExternal,
    private: row.isPrivate,
    botEligible: row.botEligible,
    observed: row.observed,
    costScheduled: row.costScheduled,
    estimated: row.isEstimated,
    attendeeCount: row.attendeeCount,
    attendees: attendees
      .filter((line) => line.meetingId === row.id)
      .map((line) => ({
        email: line.email,
        rsvp: line.rsvp,
        internal: line.isInternal,
        scheduledMinutes: line.scheduledMinutes,
        rateSnapshot: line.rateSnapshot,
        costScheduled: line.costScheduled,
        estimated: line.isEstimated,
      })),
  }));
}

export type MeetingListItem = Awaited<ReturnType<typeof listMeetings>>[number];
