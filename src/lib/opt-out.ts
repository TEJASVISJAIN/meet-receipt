import { eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, series } from "@/db/schema";
import { reconcileBots } from "./bots";

export type OptOutResult = { ok: false } | { ok: true; botErrors: string[] };

const eligibility = sql`${meeting.botRulesMet} and not ${meeting.optedOut} and not ${meeting.seriesOptedOut}`;

export async function setMeetingOptOut(meetingId: number, optedOut: boolean): Promise<OptOutResult> {
  const updated = await db.update(meeting).set({ optedOut }).where(eq(meeting.id, meetingId)).returning({ id: meeting.id });
  if (updated.length === 0) return { ok: false };
  await db.update(meeting).set({ botEligible: eligibility }).where(eq(meeting.id, meetingId));
  const { errors } = await reconcileBots(new Date(), [meetingId]);
  return { ok: true, botErrors: errors.map((error) => error.message) };
}

/** Excludes (or re-includes) every instance of the meeting's series, including future ones the calendar adds later. */
export async function setSeriesOptOut(meetingId: number, optedOut: boolean): Promise<OptOutResult> {
  const [target] = await db.select({ seriesId: meeting.seriesId }).from(meeting).where(eq(meeting.id, meetingId));
  if (!target?.seriesId) return { ok: false };
  await db.update(series).set({ optedOut }).where(eq(series.id, target.seriesId));
  const instances = await db
    .update(meeting)
    .set({ seriesOptedOut: optedOut })
    .where(eq(meeting.seriesId, target.seriesId))
    .returning({ id: meeting.id });
  await db.update(meeting).set({ botEligible: eligibility }).where(eq(meeting.seriesId, target.seriesId));
  const { errors } = await reconcileBots(new Date(), instances.map((row) => row.id));
  return { ok: true, botErrors: errors.map((error) => error.message) };
}
