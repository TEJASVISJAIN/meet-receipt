import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { adapters } from "@/adapters";
import type { RecallParticipantEvent } from "@/adapters/types";
import { db } from "@/db/client";
import { bot, meeting, meetingAttendee, meetingParticipant, person, rateBand } from "@/db/schema";
import { recomputeSpeakingShare } from "./speaking-share";
import { storeTranscript } from "./transcripts";
import { fromIso, toIso, totalMinutes, union, type Interval } from "./intervals";
import { matchName, nameTokens, type Candidate } from "./name-match";
import { rateFor } from "./rates";
import { getSettings } from "./settings";

const UNOBSERVED_SUB_CODES = new Set(["bot_kicked_from_call", "timeout_exceeded_waiting_room", "call_ended_by_platform_waiting_room_timeout", "bot_kicked_from_waiting_room"]);
const roundCents = (value: number) => Math.round(value * 100) / 100;

/** Recall keeps a bot's files 7 days; after that a retry can only fail. */
const RETRY_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;

/**
 * Processes a finished bot in three idempotent steps, each recorded on the bot:
 * 1. attendance and actual cost from participant events;
 * 2. the transcript and speaker timeline (skipped when the team removed the bot or never let it in);
 * 3. deleting everything at Recall, only once 1 and 2 are stored.
 * A failed step stops the run and is retried by the calendar cron.
 */
export async function processFinishedBot(recallBotId: string, now: Date): Promise<"processed" | "skipped" | "failed"> {
  const [row] = await db.select().from(bot).where(eq(bot.recallBotId, recallBotId));
  if (!row || row.mediaDeletedAt || (row.status !== "done" && row.status !== "fatal")) return "skipped";
  const [target] = await db.select().from(meeting).where(eq(meeting.id, row.meetingId));
  const unobserved = row.status === "fatal" || (row.endSubCode !== null && UNOBSERVED_SUB_CODES.has(row.endSubCode)) || target.botKickedAtMinute !== null || target.botNotAdmitted;
  const fail = async (error: unknown) => {
    await db.update(bot).set({ processingError: error instanceof Error ? error.message : String(error), updatedAt: now }).where(eq(bot.id, row.id));
    return "failed" as const;
  };

  if (!row.processedAt) {
    if (unobserved) {
      await keepScheduledAsActual(row.meetingId);
    } else {
      let events: RecallParticipantEvent[];
      try {
        events = await adapters().recall.getParticipantEvents(recallBotId);
      } catch (error) {
        return fail(error);
      }
      await storeParticipants(row.meetingId, events, row.callEndedAt);
      await recomputeActual(row.meetingId);
    }
    await db.update(bot).set({ processedAt: now, updatedAt: now }).where(eq(bot.id, row.id));
  }

  if (!unobserved && !row.transcriptFetchedAt) {
    try {
      await storeTranscript(row.meetingId, await adapters().recall.getTranscript(recallBotId), now);
      await recomputeSpeakingShare(row.meetingId);
    } catch (error) {
      return fail(error);
    }
    await db.update(bot).set({ transcriptFetchedAt: now, updatedAt: now }).where(eq(bot.id, row.id));
  }

  try {
    await adapters().recall.deleteMedia(recallBotId);
  } catch (error) {
    return fail(error);
  }
  await db.update(bot).set({ mediaDeletedAt: now, processingError: null, updatedAt: now }).where(eq(bot.id, row.id));
  return "processed";
}

/** Finished bots not fully processed yet, within Recall's retention window. */
export async function retryUnprocessedBots(now: Date): Promise<{ processed: number; errors: { email: string; message: string }[] }> {
  const pending = await db
    .select({ recallBotId: bot.recallBotId })
    .from(bot)
    .where(and(inArray(bot.status, ["done", "fatal"]), isNull(bot.mediaDeletedAt), gt(bot.joinAt, new Date(now.getTime() - RETRY_WINDOW_MS))));
  let processed = 0;
  const errors: { email: string; message: string }[] = [];
  for (const { recallBotId } of pending) {
    const outcome = await processFinishedBot(recallBotId, now);
    if (outcome === "processed") processed += 1;
    if (outcome === "failed") {
      const [row] = await db.select({ error: bot.processingError }).from(bot).where(eq(bot.recallBotId, recallBotId));
      errors.push({ email: `bot:${recallBotId}`, message: row?.error ?? "processing failed" });
    }
  }
  return { processed, errors };
}

export async function keepScheduledAsActual(meetingId: number) {
  const lines = await db.select().from(meetingAttendee).where(eq(meetingAttendee.meetingId, meetingId));
  for (const line of lines) {
    await db.update(meetingAttendee).set({ actualMinutes: line.scheduledMinutes, costActual: line.costScheduled }).where(eq(meetingAttendee.id, line.id));
  }
  const [target] = await db.select({ costScheduled: meeting.costScheduled }).from(meeting).where(eq(meeting.id, meetingId));
  await db.update(meeting).set({ costActual: target.costScheduled, observed: false }).where(eq(meeting.id, meetingId));
}

/** Groups events by person (email, else display name), builds join→leave stretches, merges them, and matches names. */
async function storeParticipants(meetingId: number, events: RecallParticipantEvent[], callEndedAt: Date | null) {
  const { botName } = await getSettings();
  const ordered = [...events].sort((a, b) => Date.parse(a.timestamp.absolute) - Date.parse(b.timestamp.absolute));
  const callEnd = callEndedAt?.getTime() ?? Math.max(...ordered.map((event) => Date.parse(event.timestamp.absolute)), 0);

  const groups = new Map<string, { displayName: string; email: string | null; intervals: Interval[] }>();
  const openSince = new Map<number, number>();
  const groupOf = new Map<number, string>();
  for (const event of ordered) {
    const name = event.participant.name?.trim() || `Participant ${event.participant.id}`;
    if (nameTokens(name).join(" ") === nameTokens(botName).join(" ")) continue;
    const email = event.participant.email?.toLowerCase() || null;
    const key = email ?? nameTokens(name).join(" ");
    if (!groups.has(key)) groups.set(key, { displayName: name, email, intervals: [] });
    groupOf.set(event.participant.id, key);
    const at = Date.parse(event.timestamp.absolute);
    if (event.action === "join" && !openSince.has(event.participant.id)) openSince.set(event.participant.id, at);
    if (event.action === "leave" && openSince.has(event.participant.id)) {
      groups.get(key)!.intervals.push([openSince.get(event.participant.id)!, at]);
      openSince.delete(event.participant.id);
    }
  }
  for (const [participantId, since] of openSince) groups.get(groupOf.get(participantId)!)!.intervals.push([since, Math.max(callEnd, since)]);

  const [roster, invitees] = await Promise.all([matchCandidates(), db.select({ personId: meetingAttendee.personId }).from(meetingAttendee).where(eq(meetingAttendee.meetingId, meetingId))]);
  const inviteeIds = new Set(invitees.map((row) => row.personId).filter((id): id is number => id !== null));

  await db.delete(meetingParticipant).where(eq(meetingParticipant.meetingId, meetingId));
  for (const group of groups.values()) {
    const match = matchName(group.displayName, group.email, roster, inviteeIds);
    await db.insert(meetingParticipant).values({
      meetingId,
      displayName: group.displayName,
      email: group.email,
      intervals: toIso(union(group.intervals)),
      personId: match?.personId ?? null,
      matchStatus: match ? "matched" : "unmatched",
      matchMethod: match?.method ?? null,
    });
  }
}

async function matchCandidates(): Promise<Candidate[]> {
  return db
    .select({ id: person.id, email: person.email, name: person.name, aliases: person.aliases })
    .from(person)
    .where(and(eq(person.active, true), eq(person.isInternal, true)));
}

/** Actual minutes and cost per internal person from the matched participants; adds uninvited colleagues who showed up. */
export async function recomputeActual(meetingId: number) {
  const participants = await db.select().from(meetingParticipant).where(eq(meetingParticipant.meetingId, meetingId));
  const presence = new Map<number, Interval[]>();
  for (const participant of participants) {
    if (participant.personId === null || participant.matchStatus !== "matched") continue;
    presence.set(participant.personId, [...(presence.get(participant.personId) ?? []), ...fromIso(participant.intervals)]);
  }

  const lines = await db.select().from(meetingAttendee).where(eq(meetingAttendee.meetingId, meetingId));
  const invited = new Set(lines.map((line) => line.personId));
  const uninvited = [...presence.keys()].filter((personId) => !invited.has(personId));
  if (uninvited.length) {
    const [{ loadedMultiplier }, bands, people] = await Promise.all([
      getSettings(),
      db.select({ hourlyRate: rateBand.hourlyRate }).from(rateBand),
      db.select({ id: person.id, email: person.email, bandRate: rateBand.hourlyRate }).from(person).leftJoin(rateBand, eq(person.rateBandId, rateBand.id)).where(inArray(person.id, uninvited)),
    ]);
    for (const extra of people) {
      const rate = rateFor(extra.bandRate, bands.map((band) => band.hourlyRate), loadedMultiplier);
      await db
        .insert(meetingAttendee)
        .values({ meetingId, email: extra.email, personId: extra.id, rsvp: "notInvited", isInternal: true, scheduledMinutes: 0, rateSnapshot: rate.hourlyRate, isEstimated: rate.estimated })
        .onConflictDoNothing();
    }
  }

  let total = 0;
  for (const line of await db.select().from(meetingAttendee).where(eq(meetingAttendee.meetingId, meetingId))) {
    if (!line.isInternal) {
      await db.update(meetingAttendee).set({ actualMinutes: null, costActual: null }).where(eq(meetingAttendee.id, line.id));
      continue;
    }
    const minutes = line.personId !== null ? totalMinutes(presence.get(line.personId) ?? []) : 0;
    const cost = roundCents((minutes / 60) * line.rateSnapshot);
    total += cost;
    await db.update(meetingAttendee).set({ actualMinutes: minutes, costActual: cost }).where(eq(meetingAttendee.id, line.id));
  }
  await db
    .update(meeting)
    .set({ costActual: roundCents(total), observed: true, unrecognizedParticipant: participants.some((participant) => participant.matchStatus !== "matched") })
    .where(eq(meeting.id, meetingId));
}

/**
 * Founder resolves a display name: to a roster person (remembered as an alias, and applied to the same
 * unmatched name in other meetings) or as an outsider. Affected meetings are re-priced.
 */
export async function resolveParticipant(participantId: number, resolution: { personId: number } | "external"): Promise<boolean> {
  const [participant] = await db.select().from(meetingParticipant).where(eq(meetingParticipant.id, participantId));
  if (!participant) return false;

  if (resolution === "external") {
    await db.update(meetingParticipant).set({ personId: null, matchStatus: "external", matchMethod: "manual" }).where(eq(meetingParticipant.id, participantId));
    await recomputeActual(participant.meetingId);
    await recomputeSpeakingShare(participant.meetingId);
    return true;
  }

  const [target] = await db.select().from(person).where(eq(person.id, resolution.personId));
  if (!target) return false;
  const normalized = nameTokens(participant.displayName).join(" ");
  if (!target.aliases.some((alias) => nameTokens(alias).join(" ") === normalized)) {
    await db.update(person).set({ aliases: [...target.aliases, participant.displayName] }).where(eq(person.id, target.id));
  }
  const sameName = (await db.select().from(meetingParticipant).where(eq(meetingParticipant.matchStatus, "unmatched"))).filter(
    (row) => row.id === participantId || nameTokens(row.displayName).join(" ") === normalized,
  );
  for (const row of sameName) {
    await db.update(meetingParticipant).set({ personId: target.id, matchStatus: "matched", matchMethod: "manual" }).where(eq(meetingParticipant.id, row.id));
  }
  for (const meetingId of new Set(sameName.map((row) => row.meetingId))) {
    await recomputeActual(meetingId);
    await recomputeSpeakingShare(meetingId);
  }
  return true;
}
