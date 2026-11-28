import { and, eq, gt, inArray, lte } from "drizzle-orm";
import { adapters } from "@/adapters";
import { db } from "@/db/client";
import { alert, extraction, meeting, meetingParticipant, orgSettings, person } from "@/db/schema";
import { latestBotFor } from "./bots";
import { MAX_EXTRACTION_ATTEMPTS } from "./extraction";
import { openPoll } from "./poll";
import { fromIso } from "./intervals";
import { getMeeting, type MeetingDetail } from "./meetings";
import { attendanceLine, composeReceipt, type Audience, type ReceiptData } from "./receipt-message";
import { getSettings } from "./settings";

const HOUR = 60 * 60 * 1000;
/** Receipts are only sent for meetings that ended this recently, matching the calendar re-poll window. */
const SEND_WINDOW_MS = 48 * HOUR;
/** How long a finished recording may wait for its extraction before the receipt goes without it. */
const EXTRACTION_WAIT_MS = 2 * HOUR;
/** A bot still not finished this long after the scheduled end is treated as never reporting back. */
const BOT_WAIT_MS = 6 * HOUR;

const RECEIPT_TYPE: Record<Audience, "receipt_attendee" | "receipt_organizer" | "founder_cost_alert"> = {
  attendee: "receipt_attendee",
  organizer: "receipt_organizer",
  founder: "founder_cost_alert",
};
const IN_PROGRESS = new Set(["scheduled", "joining", "waiting_room", "in_call", "call_ended"]);

type Errors = { email: string; message: string }[];

/**
 * Sends post-meeting receipts for meetings that ended in the last two days (and after the calendar was
 * first connected, so the 90-day backfill never sends anything):
 * - attendees and organizer of every bot-eligible meeting;
 * - the organizer of any meeting whose cost is over the threshold, bot or not;
 * - founders, an alert with the breakdown, when the recorded actual cost is over the threshold.
 * Each person gets the most complete version they're entitled to, once. Every DM is an alert row.
 */
export async function sendReceipts(now: Date, onlyMeetingIds?: number[]): Promise<{ sent: number; errors: Errors }> {
  const [org] = await db.select({ firstSynced: orgSettings.calendarFirstSyncedAt }).from(orgSettings);
  if (!org?.firstSynced) return { sent: 0, errors: [] };
  const since = new Date(Math.max(now.getTime() - SEND_WINDOW_MS, org.firstSynced.getTime()));
  const settings = await getSettings();

  const filters = [eq(meeting.isPriced, true), eq(meeting.cancelled, false), gt(meeting.scheduledEnd, since), lte(meeting.scheduledEnd, now)];
  if (onlyMeetingIds) filters.push(inArray(meeting.id, onlyMeetingIds.length ? onlyMeetingIds : [-1]));
  const candidates = await db.select().from(meeting).where(and(...filters));

  let sent = 0;
  const errors: Errors = [];
  for (const row of candidates) {
    const overThreshold = (row.observed && row.costActual !== null ? row.costActual : row.costScheduled) > settings.alertThreshold;
    if (!row.botEligible && !overThreshold) continue; // 1:1s and small unrecorded meetings: dashboard only
    if (!(await readyForReceipts(row, now))) continue;

    const detail = (await getMeeting(row.id))!;
    // The founder alert is about actual cost, so it needs a recording; calendar estimates alert only the organizer.
    const founderAlert = overThreshold && row.observed;
    const plan = await recipients(row, detail, { overThreshold, founderAlert }, settings.founderAllowlist);
    if (plan.length === 0) continue;
    const data: ReceiptData = { meeting: detail, ...(await observedFacts(row)), timezone: settings.timezone, threshold: settings.alertThreshold, appUrl: process.env.APP_URL ?? "" };

    for (const { recipient, audience, attended } of plan) {
      const type = RECEIPT_TYPE[audience];
      const claimed = await db
        .insert(alert)
        .values({ meetingId: row.id, seriesId: row.seriesId, type, recipientEmail: recipient.email, slackUserId: recipient.slackUserId, cost: detail.observed && detail.costActual !== null ? detail.costActual : detail.costScheduled, sentAt: now })
        .onConflictDoNothing()
        .returning({ id: alert.id });
      if (claimed.length === 0) continue;
      const withPoll = attended && row.botEligible && row.botKickedAtMinute === null && !row.botNotAdmitted;
      try {
        const landed = await adapters().slack.sendDm(recipient.slackUserId, composeReceipt(data, audience, { poll: withPoll }));
        await db.update(alert).set({ slackChannel: landed.channel, slackTs: landed.ts, withPoll }).where(eq(alert.id, claimed[0].id));
        if (withPoll) await openPoll(row.id, now);
        sent += 1;
      } catch (error) {
        // Release the claim so the next cron run tries again.
        await db.delete(alert).where(eq(alert.id, claimed[0].id));
        errors.push({ email: recipient.email, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return { sent, errors };
}

/** True once everything that will ever be known about the meeting is in, or waiting longer won't help. */
async function readyForReceipts(row: typeof meeting.$inferSelect, now: Date): Promise<boolean> {
  const latest = await latestBotFor(row.id);
  if (!latest || latest.status === "cancelled") return true;
  if (IN_PROGRESS.has(latest.status) || !latest.processedAt) return now.getTime() - row.scheduledEnd.getTime() > BOT_WAIT_MS;
  if (!row.observed || row.botKickedAtMinute !== null || row.botNotAdmitted) return true;

  const [extracted] = await db.select({ status: extraction.status, attempts: extraction.attempts }).from(extraction).where(eq(extraction.meetingId, row.id));
  if (extracted?.status === "done" || (extracted?.status === "failed" && extracted.attempts >= MAX_EXTRACTION_ATTEMPTS)) return true;
  return now.getTime() - latest.processedAt.getTime() > EXTRACTION_WAIT_MS;
}

interface Recipient {
  email: string;
  slackUserId: string;
}

/** Each reachable person once, with the most complete receipt they're entitled to. */
async function recipients(row: typeof meeting.$inferSelect, detail: MeetingDetail, { overThreshold, founderAlert }: { overThreshold: boolean; founderAlert: boolean }, founderAllowlist: string[]) {
  const attendedEmails = new Set(
    detail.attendees.filter((line) => line.internal && (detail.observed && line.actualMinutes !== null ? line.actualMinutes > 0 : line.scheduledMinutes > 0)).map((line) => line.email),
  );
  const wanted = new Map<string, Audience>();
  if (founderAlert) for (const email of founderAllowlist) wanted.set(email, "founder");
  if (row.organizerEmail && (row.botEligible || overThreshold) && !wanted.has(row.organizerEmail)) wanted.set(row.organizerEmail, "organizer");
  if (row.botEligible) for (const email of attendedEmails) if (!wanted.has(email)) wanted.set(email, "attendee");
  if (wanted.size === 0) return [];

  const people = await db.select().from(person).where(inArray(person.email, [...wanted.keys()]));
  return people
    .filter((entry): entry is typeof entry & { slackUserId: string } => entry.isInternal && entry.active && entry.slackUserId !== null)
    .map((entry) => ({ recipient: { email: entry.email, slackUserId: entry.slackUserId } satisfies Recipient, audience: wanted.get(entry.email)!, attended: attendedEmails.has(entry.email) }));
}

/** Call length and the organizer's attendance line, from what the bot saw. */
async function observedFacts(row: typeof meeting.$inferSelect): Promise<Pick<ReceiptData, "actualMinutes" | "attendanceLine">> {
  const latest = await latestBotFor(row.id);
  if (!row.observed || !latest?.callEndedAt) return { actualMinutes: null, attendanceLine: null };
  const participants = await db.select().from(meetingParticipant).where(eq(meetingParticipant.meetingId, row.id));

  // One entry per person: a matched person on two devices counts once.
  const spans = new Map<string, { firstJoin: Date; lastLeave: Date }>();
  for (const participant of participants) {
    const intervals = fromIso(participant.intervals);
    if (intervals.length === 0) continue;
    const key = participant.personId !== null ? `person:${participant.personId}` : `participant:${participant.id}`;
    const firstJoin = new Date(Math.min(...intervals.map(([start]) => start)));
    const lastLeave = new Date(Math.max(...intervals.map(([, end]) => end)));
    const known = spans.get(key);
    spans.set(key, known ? { firstJoin: firstJoin < known.firstJoin ? firstJoin : known.firstJoin, lastLeave: lastLeave > known.lastLeave ? lastLeave : known.lastLeave } : { firstJoin, lastLeave });
  }
  const callStart = latest.admittedAt ?? row.scheduledStart;
  return {
    actualMinutes: Math.max(0, Math.round((latest.callEndedAt.getTime() - callStart.getTime()) / 60_000)),
    attendanceLine: attendanceLine([...spans.values()], row.scheduledStart, row.scheduledEnd, latest.callEndedAt),
  };
}
