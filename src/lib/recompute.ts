import { eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, meetingAttendee, person, rateBand } from "@/db/schema";
import { keepScheduledAsActual, recomputeActual } from "./attendance";
import { rateFor } from "./rates";
import { getSettings } from "./settings";

const roundCents = (value: number) => Math.round(value * 100) / 100;

/**
 * Re-snapshots every internal attendee's rate at today's bands and multiplier, then recalculates the
 * scheduled and actual cost, for these meetings only. This deliberately rewrites history for that
 * scope: rates are otherwise frozen once a meeting ends, so a band change alone never touches the past.
 */
export async function recomputeMeetings(meetingIds: number[]): Promise<{ meetings: number; before: number; after: number }> {
  if (meetingIds.length === 0) return { meetings: 0, before: 0, after: 0 };
  const [{ loadedMultiplier }, bands, people] = await Promise.all([
    getSettings(),
    db.select({ hourlyRate: rateBand.hourlyRate }).from(rateBand),
    db.select({ id: person.id, email: person.email, bandRate: rateBand.hourlyRate }).from(person).leftJoin(rateBand, eq(person.rateBandId, rateBand.id)),
  ]);
  const bandRates = bands.map((band) => band.hourlyRate);
  const byId = new Map(people.map((entry) => [entry.id, entry.bandRate]));
  const byEmail = new Map(people.map((entry) => [entry.email, entry.bandRate]));

  const targets = await db.select().from(meeting).where(inArray(meeting.id, meetingIds));
  let before = 0;
  let after = 0;
  for (const target of targets) {
    before += target.observed && target.costActual !== null ? target.costActual : target.costScheduled;
    const lines = await db.select().from(meetingAttendee).where(eq(meetingAttendee.meetingId, target.id));
    let scheduled = 0;
    let estimated = false;
    for (const line of lines) {
      if (!line.isInternal) continue;
      const bandRate = (line.personId !== null ? byId.get(line.personId) : byEmail.get(line.email)) ?? null;
      const rate = rateFor(bandRate, bandRates, loadedMultiplier);
      const costScheduled = roundCents((line.scheduledMinutes / 60) * rate.hourlyRate);
      await db.update(meetingAttendee).set({ rateSnapshot: rate.hourlyRate, isEstimated: rate.estimated, costScheduled }).where(eq(meetingAttendee.id, line.id));
      if (line.scheduledMinutes > 0) {
        scheduled += costScheduled;
        estimated ||= rate.estimated;
      }
    }
    await db.update(meeting).set({ costScheduled: target.isPriced ? roundCents(scheduled) : 0, isEstimated: target.isPriced && estimated }).where(eq(meeting.id, target.id));

    // Actual cost follows the new snapshots: from attendance when recorded, else from the calendar.
    if (target.observed) await recomputeActual(target.id);
    else if (target.costActual !== null) await keepScheduledAsActual(target.id);

    const [updated] = await db.select({ observed: meeting.observed, costActual: meeting.costActual, costScheduled: meeting.costScheduled }).from(meeting).where(eq(meeting.id, target.id));
    after += updated.observed && updated.costActual !== null ? updated.costActual : updated.costScheduled;
  }
  return { meetings: targets.length, before: roundCents(before), after: roundCents(after) };
}

export async function recomputeSeries(seriesId: string) {
  const instances = await db.select({ id: meeting.id }).from(meeting).where(eq(meeting.seriesId, seriesId));
  return recomputeMeetings(instances.map((row) => row.id));
}
