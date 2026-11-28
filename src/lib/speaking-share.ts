import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, meetingParticipant, person, speakingShare, transcript } from "@/db/schema";
import { nameTokens } from "./name-match";

/** One voice holding more than this share of a big meeting usually means a shared room microphone. */
const HYBRID_SHARE = 80;
const HYBRID_MIN_ATTENDEES = 5;

/** Merged length of possibly overlapping [start, end] second ranges. */
function mergedSeconds(ranges: [number, number][]): number {
  const sorted = ranges.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let current: [number, number] | null = null;
  for (const [start, end] of sorted) {
    if (current && start <= current[1]) current[1] = Math.max(current[1], end);
    else {
      if (current) total += current[1] - current[0];
      current = [start, end];
    }
  }
  if (current) total += current[1] - current[0];
  return total;
}

/**
 * Shares in tenths of a percent that add up to exactly 100.0: largest-remainder rounding, so the
 * page never shows 99.9% or 100.1%.
 */
function sharesSummingTo100(seconds: number[]): number[] {
  const total = seconds.reduce((sum, value) => sum + value, 0);
  if (total === 0) return seconds.map(() => 0);
  const exact = seconds.map((value) => (value / total) * 1000);
  const floors = exact.map(Math.floor);
  let left = 1000 - floors.reduce((sum, value) => sum + value, 0);
  const byRemainder = exact.map((value, index) => ({ index, remainder: value - floors[index] })).sort((a, b) => b.remainder - a.remainder);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    floors[index] += 1;
    left -= 1;
  }
  return floors.map((tenths) => tenths / 10);
}

/**
 * Seconds spoken and share per matched person, plus one "unmatched" bucket (personId null) for
 * voices not matched to the roster. A person on two devices counts once: their ranges are merged.
 * Recomputed whenever a name is matched; once the transcript is purged the last result stands.
 */
export async function recomputeSpeakingShare(meetingId: number): Promise<boolean> {
  const [stored] = await db.select({ timeline: transcript.speakerTimeline }).from(transcript).where(eq(transcript.meetingId, meetingId));
  if (!stored?.timeline) return false;

  const matches = await db
    .select({ displayName: meetingParticipant.displayName, personId: meetingParticipant.personId })
    .from(meetingParticipant)
    .where(and(eq(meetingParticipant.meetingId, meetingId), eq(meetingParticipant.matchStatus, "matched")));
  const personFor = new Map(matches.map((match) => [nameTokens(match.displayName).join(" "), match.personId]));

  const ranges = new Map<number | null, [number, number][]>();
  for (const interval of stored.timeline) {
    const personId = personFor.get(nameTokens(interval.displayName).join(" ")) ?? null;
    ranges.set(personId, [...(ranges.get(personId) ?? []), [interval.startSeconds, interval.endSeconds]]);
  }
  const buckets = [...ranges].map(([personId, list]) => ({ personId, seconds: Math.round(mergedSeconds(list)) })).filter((bucket) => bucket.seconds > 0);
  const shares = sharesSummingTo100(buckets.map((bucket) => bucket.seconds));

  await db.transaction(async (tx) => {
    await tx.delete(speakingShare).where(eq(speakingShare.meetingId, meetingId));
    if (buckets.length > 0) {
      await tx.insert(speakingShare).values(buckets.map((bucket, index) => ({ meetingId, personId: bucket.personId, seconds: bucket.seconds, share: shares[index] })));
    }
  });
  return true;
}

export interface SpeakingShareView {
  /** Largest first; the unmatched bucket (name null) last. */
  speakers: { name: string | null; seconds: number; share: number }[];
  /** True when one named person holds over 80% in a meeting of five or more: likely a shared room mic. */
  hybridRoomCaveat: boolean;
}

/** Speaking share by name. Founders only (and organizers, from the receipt slice); never attendees. */
export async function speakingShareFor(meetingId: number): Promise<SpeakingShareView | null> {
  const rows = await db
    .select({ personId: speakingShare.personId, name: person.name, seconds: speakingShare.seconds, share: speakingShare.share })
    .from(speakingShare)
    .leftJoin(person, eq(speakingShare.personId, person.id))
    .where(eq(speakingShare.meetingId, meetingId))
    .orderBy(asc(speakingShare.id));
  if (rows.length === 0) return null;
  const [target] = await db.select({ attendeeCount: meeting.attendeeCount }).from(meeting).where(eq(meeting.id, meetingId));

  const speakers = rows
    .map((row) => ({ name: row.personId === null ? null : row.name, seconds: row.seconds, share: row.share }))
    .sort((a, b) => Number(a.name === null) - Number(b.name === null) || b.seconds - a.seconds);
  const hybridRoomCaveat = target.attendeeCount >= HYBRID_MIN_ATTENDEES && speakers.some((speaker) => speaker.name !== null && speaker.share > HYBRID_SHARE);
  return { speakers, hybridRoomCaveat };
}
