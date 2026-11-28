import { and, eq, max } from "drizzle-orm";
import { adapters } from "@/adapters";
import { db } from "@/db/client";
import { alert, meeting, meetingAttendee, person } from "@/db/schema";
import { frequencyFromRecurrence } from "./recurrence";
import { series } from "@/db/schema";
import { getSettings } from "./settings";

const TYPE = "pre_meeting_threshold";

/**
 * DMs the organizer when an upcoming meeting that was just created or grew is scheduled to cost more
 * than the threshold. Recurring meetings alert once per series; a repeat alert needs a higher cost.
 */
export async function sendPreMeetingAlerts(
  meetingIds: number[],
  now: Date,
): Promise<{ sent: number; errors: { email: string; message: string }[] }> {
  const errors: { email: string; message: string }[] = [];
  if (meetingIds.length === 0) return { sent: 0, errors };
  const { alertThreshold, timezone } = await getSettings();
  let sent = 0;
  for (const id of meetingIds) {
    const [row] = await db.select().from(meeting).where(eq(meeting.id, id));
    if (!row || !row.isPriced || row.cancelled || row.scheduledStart <= now || row.costScheduled <= alertThreshold || !row.organizerEmail) continue;

    const [organizer] = await db.select().from(person).where(eq(person.email, row.organizerEmail));
    if (!organizer?.slackUserId || !organizer.isInternal || !organizer.active) continue;

    const scope = row.seriesId ? eq(alert.seriesId, row.seriesId) : eq(alert.meetingId, row.id);
    const [{ alerted }] = await db
      .select({ alerted: max(alert.cost) })
      .from(alert)
      .where(and(eq(alert.type, TYPE), eq(alert.recipientEmail, organizer.email), scope));
    if (alerted !== null && Number(alerted) >= row.costScheduled) continue;

    const text = await composeMessage(row, alertThreshold, timezone);
    try {
      await adapters().slack.sendDm(organizer.slackUserId, { text });
    } catch (error) {
      // Not logged as sent, so the next time this meeting grows the alert is tried again.
      errors.push({ email: organizer.email, message: error instanceof Error ? error.message : String(error) });
      continue;
    }
    await db.insert(alert).values({
      meetingId: row.id,
      seriesId: row.seriesId,
      type: TYPE,
      recipientEmail: organizer.email,
      slackUserId: organizer.slackUserId,
      cost: row.costScheduled,
      sentAt: now,
    });
    sent += 1;
  }
  return { sent, errors };
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function cadence(instancesPerYear: number): string | null {
  const known: [number, string][] = [[260, "every weekday"], [365, "every day"], [52, "every week"], [26, "every other week"], [12, "every month"], [4, "every quarter"]];
  return known.find(([perYear]) => Math.abs(perYear - instancesPerYear) < 0.5)?.[1] ?? null;
}

async function composeMessage(row: typeof meeting.$inferSelect, threshold: number, timezone: string): Promise<string> {
  const charged = (await db.select({ rate: meetingAttendee.rateSnapshot, minutes: meetingAttendee.scheduledMinutes }).from(meetingAttendee).where(eq(meetingAttendee.meetingId, row.id))).filter(
    (line) => line.minutes > 0,
  );
  const hourly = Math.round(charged.reduce((sum, line) => sum + line.rate, 0) / 10) * 10;
  const minutes = Math.round((row.scheduledEnd.getTime() - row.scheduledStart.getTime()) / 60_000);
  const when = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(row.scheduledStart);

  const lines = [
    `Heads-up from Meet Receipt: *${row.title}* on ${when} is scheduled with ${row.attendeeCount} people.`,
    `That's about ${dollars.format(hourly)} an hour, or ${dollars.format(row.costScheduled)} for the ${minutes} minutes.`,
  ];
  if (row.seriesId) {
    const [rule] = await db.select({ recurrence: series.recurrence }).from(series).where(eq(series.id, row.seriesId));
    const perYear = frequencyFromRecurrence(rule?.recurrence)?.instancesPerYear;
    const repeats = perYear ? cadence(perYear) : null;
    if (perYear && repeats) lines.push(`It repeats ${repeats}, so at this size it runs about ${dollars.format(Math.round(row.costScheduled * perYear))} a year.`);
  }
  lines.push(`Your company's alert threshold is ${dollars.format(threshold)} per meeting. Nothing to do: this is so you know before it happens.`);
  return lines.join(" ");
}
