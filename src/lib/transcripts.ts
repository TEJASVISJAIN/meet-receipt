import { and, desc, eq, isNull, lte } from "drizzle-orm";
import type { RecallSpeakerSegment, RecallTranscriptBlock } from "@/adapters/types";
import { db } from "@/db/client";
import { bot, meeting, meetingParticipant, person, transcript, type SpeakingInterval, type TranscriptSegment } from "@/db/schema";
import { nameTokens } from "./name-match";
import { getSettings } from "./settings";

const DAY = 86_400_000;
const nameOf = (participant: { name: string | null; id: number }) => participant.name?.trim() || `Participant ${participant.id}`;
const seconds = (value: number) => Math.round(value * 10) / 10;

/** Stores Recall's transcript and speaker timeline, expiring after the org's retention period. */
export async function storeTranscript(meetingId: number, files: { transcript: RecallTranscriptBlock[]; speakerTimeline: RecallSpeakerSegment[] }, now: Date) {
  const { transcriptRetentionDays } = await getSettings();
  const segments: TranscriptSegment[] = files.transcript
    .filter((block) => block.words.length > 0)
    .map((block) => ({
      displayName: nameOf(block.participant),
      startSeconds: seconds(block.words[0].start_timestamp.relative),
      endSeconds: seconds(block.words.at(-1)!.end_timestamp.relative),
      text: block.words.map((word) => word.text).join(" "),
    }));
  const speakerTimeline: SpeakingInterval[] = files.speakerTimeline.map((entry) => ({
    displayName: nameOf(entry.participant),
    startSeconds: seconds(entry.start_timestamp.relative),
    endSeconds: seconds(entry.end_timestamp.relative),
  }));
  const values = { segments, speakerTimeline, fetchedAt: now, expiresAt: new Date(now.getTime() + transcriptRetentionDays * DAY), purgedAt: null };
  await db.insert(transcript).values({ meetingId, ...values }).onConflictDoUpdate({ target: transcript.meetingId, set: values });
}

/** Clears transcript text past its expiry. Costs, attendance and anything derived stay. */
export async function purgeExpiredTranscripts(now: Date): Promise<number> {
  const purged = await db
    .update(transcript)
    .set({ segments: null, speakerTimeline: null, purgedAt: now })
    .where(and(lte(transcript.expiresAt, now), isNull(transcript.purgedAt)))
    .returning({ id: transcript.id });
  return purged.length;
}

export type TranscriptView =
  | { status: "available"; expiresAt: string; segments: { speaker: string; startSeconds: number; endSeconds: number; text: string }[] }
  | { status: "expired"; expiresAt: string; segments: [] }
  | { status: "pending" | "none" };

/** The transcript as founders see it, with speakers named through the meeting's current name matches. */
export async function transcriptFor(meetingId: number): Promise<TranscriptView> {
  const [row] = await db.select().from(transcript).where(eq(transcript.meetingId, meetingId));
  if (!row) {
    const [latest] = await db.select().from(bot).where(eq(bot.meetingId, meetingId)).orderBy(desc(bot.id)).limit(1);
    const [target] = await db.select({ kicked: meeting.botKickedAtMinute, notAdmitted: meeting.botNotAdmitted }).from(meeting).where(eq(meeting.id, meetingId));
    const awaiting = latest?.status === "done" && !latest.transcriptFetchedAt && target.kicked === null && !target.notAdmitted;
    return { status: awaiting ? "pending" : "none" };
  }
  if (row.purgedAt || !row.segments) return { status: "expired", expiresAt: row.expiresAt.toISOString(), segments: [] };

  const matches = await db
    .select({ displayName: meetingParticipant.displayName, personName: person.name })
    .from(meetingParticipant)
    .innerJoin(person, eq(meetingParticipant.personId, person.id))
    .where(and(eq(meetingParticipant.meetingId, meetingId), eq(meetingParticipant.matchStatus, "matched")));
  const rosterName = new Map(matches.map((match) => [nameTokens(match.displayName).join(" "), match.personName]));
  return {
    status: "available",
    expiresAt: row.expiresAt.toISOString(),
    segments: row.segments.map((segment) => ({
      speaker: rosterName.get(nameTokens(segment.displayName).join(" ")) ?? segment.displayName,
      startSeconds: segment.startSeconds,
      endSeconds: segment.endSeconds,
      text: segment.text,
    })),
  };
}
