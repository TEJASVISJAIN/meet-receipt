import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { alert, meeting, meetingAttendee, meetingParticipant, person } from "@/db/schema";
import { fromIso, totalMinutes } from "./intervals";
import { latestBotFor } from "./bots";
import { getSeries } from "./series";
import { extractionFor } from "./extraction";
import { pollFor } from "./poll";
import { speakingShareFor } from "./speaking-share";
import { transcriptFor } from "./transcripts";

export type MeetingSort = "cost" | "date";

export interface MeetingListOptions {
  sort?: MeetingSort;
  /** Only meetings this person was charged for. */
  personEmail?: string;
  /** Include unpriced meetings (diagnostics); priced only by default. */
  includeUnpriced?: boolean;
}

/** Observed cost when a bot measured it, otherwise scheduled. */
const effectiveCost = sql`coalesce(${meeting.costActual}, ${meeting.costScheduled})`;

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
    .orderBy(...(sort === "cost" ? [desc(effectiveCost), desc(meeting.scheduledStart)] : [desc(meeting.scheduledStart)]), asc(meeting.id))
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
    costActual: row.costActual,
    cost: row.costActual ?? row.costScheduled,
    unrecognizedParticipant: row.unrecognizedParticipant,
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
        actualMinutes: line.actualMinutes,
        costActual: line.costActual,
        estimated: line.isEstimated,
      })),
  }));
}

export type MeetingListItem = Awaited<ReturnType<typeof listMeetings>>[number];

export async function getMeeting(id: number) {
  if (!Number.isInteger(id)) return null;
  const [row] = await db.select().from(meeting).where(eq(meeting.id, id));
  if (!row) return null;
  const [attendees, seriesSummary, latestBot, participants, transcriptView, extractionView, speakingView, receiptsSent, pollView] = await Promise.all([
    db
      .select({
        email: meetingAttendee.email,
        name: person.name,
        rsvp: meetingAttendee.rsvp,
        internal: meetingAttendee.isInternal,
        scheduledMinutes: meetingAttendee.scheduledMinutes,
        rateSnapshot: meetingAttendee.rateSnapshot,
        costScheduled: meetingAttendee.costScheduled,
        actualMinutes: meetingAttendee.actualMinutes,
        costActual: meetingAttendee.costActual,
        estimated: meetingAttendee.isEstimated,
      })
      .from(meetingAttendee)
      .leftJoin(person, eq(meetingAttendee.personId, person.id))
      .where(eq(meetingAttendee.meetingId, id))
      .orderBy(desc(meetingAttendee.costScheduled), asc(meetingAttendee.email)),
    row.seriesId ? getSeries(row.seriesId) : null,
    latestBotFor(id),
    db
      .select({
        id: meetingParticipant.id,
        displayName: meetingParticipant.displayName,
        intervals: meetingParticipant.intervals,
        personId: meetingParticipant.personId,
        personName: person.name,
        matchStatus: meetingParticipant.matchStatus,
        matchMethod: meetingParticipant.matchMethod,
      })
      .from(meetingParticipant)
      .leftJoin(person, eq(meetingParticipant.personId, person.id))
      .where(eq(meetingParticipant.meetingId, id))
      .orderBy(asc(meetingParticipant.displayName)),
    transcriptFor(id),
    extractionFor(id),
    speakingShareFor(id),
    db
      .select({ type: alert.type, recipientEmail: alert.recipientEmail, name: person.name, sentAt: alert.sentAt })
      .from(alert)
      .leftJoin(person, eq(alert.recipientEmail, person.email))
      .where(and(eq(alert.meetingId, id), inArray(alert.type, ["receipt_attendee", "receipt_organizer", "founder_cost_alert"])))
      .orderBy(asc(alert.sentAt), asc(alert.id)),
    pollFor(id),
  ]);
  return {
    id: row.id,
    title: row.title,
    organizerEmail: row.organizerEmail,
    scheduledStart: row.scheduledStart.toISOString(),
    scheduledEnd: row.scheduledEnd.toISOString(),
    platform: row.platform,
    meetUrl: row.meetUrl,
    priced: row.isPriced,
    external: row.isExternal,
    private: row.isPrivate,
    botEligible: row.botEligible,
    botRulesMet: row.botRulesMet,
    optedOut: row.optedOut,
    seriesOptedOut: row.seriesOptedOut,
    botKickedAtMinute: row.botKickedAtMinute,
    botNotAdmitted: row.botNotAdmitted,
    bot: latestBot
      ? {
          status: latestBot.status,
          joinAt: latestBot.joinAt.toISOString(),
          admittedAt: latestBot.admittedAt?.toISOString() ?? null,
          endSubCode: latestBot.endSubCode,
        }
      : null,
    observed: row.observed,
    cancelled: row.cancelled,
    costScheduled: row.costScheduled,
    costActual: row.costActual,
    unrecognizedParticipant: row.unrecognizedParticipant,
    estimated: row.isEstimated,
    attendeeCount: row.attendeeCount,
    attendees,
    transcript: transcriptView,
    extraction: extractionView,
    speakingShare: speakingView,
    poll: pollView,
    receipts: receiptsSent.map((receipt) => ({ ...receipt, sentAt: receipt.sentAt.toISOString() })),
    participants: participants.map(({ intervals, ...participant }) => ({ ...participant, minutes: totalMinutes(fromIso(intervals)) })),
    series: seriesSummary
      ? { id: seriesSummary.id, title: seriesSummary.title, annualRunRate: seriesSummary.annualRunRate, instancesPerYear: seriesSummary.instancesPerYear }
      : null,
  };
}

export type MeetingDetail = NonNullable<Awaited<ReturnType<typeof getMeeting>>>;
