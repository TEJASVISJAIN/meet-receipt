import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { adapters } from "@/adapters";
import { db } from "@/db/client";
import { extraction, meeting, meetingAttendee, meetingParticipant, person, transcript, type StoredActionItem } from "@/db/schema";
import { validateExtraction, type ExtractionInput } from "./extraction-schema";
import { matchName, type Candidate } from "./name-match";
import { getSettings } from "./settings";
import { transcriptFor } from "./transcripts";

/** A model call that hasn't finished in this long is treated as abandoned and may be claimed again. */
const STALE_CLAIM_MS = 10 * 60 * 1000;
export const MAX_EXTRACTION_ATTEMPTS = 3;
/** Each call can take a minute; keep a cron run well inside its time limit. */
const PER_RUN_LIMIT = 3;

const clock = (seconds: number) => {
  const whole = Math.floor(seconds);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * Extracts decisions, action items, open questions, topics and a summary from a meeting's stored
 * transcript. Output that fails the schema is rejected whole: the meeting is marked failed, nothing
 * partial is kept. Returns "skipped" when there's no transcript, it's already done, someone else holds
 * the claim, or the attempts are used up.
 */
export async function extractMeeting(meetingId: number, now: Date): Promise<"done" | "failed" | "skipped"> {
  const view = await transcriptFor(meetingId);
  if (view.status !== "available" || view.segments.length === 0) return "skipped";
  if (!(await claim(meetingId, now))) return "skipped";

  const fail = async (message: string) => {
    await db.update(extraction).set({ status: "failed", error: message }).where(eq(extraction.meetingId, meetingId));
    return "failed" as const;
  };

  const [target] = await db.select({ title: meeting.title, start: meeting.scheduledStart }).from(meeting).where(eq(meeting.id, meetingId));
  const { timezone } = await getSettings();
  const people = await meetingPeople(meetingId);
  const speakers = view.segments.map((segment) => segment.speaker);
  const input: ExtractionInput = {
    meetingTitle: target.title,
    meetingDate: target.start.toLocaleDateString("en-CA", { timeZone: timezone }),
    attendeeNames: [...new Set([...people.attending.map((candidate) => candidate.name), ...speakers])].sort(),
    transcript: view.segments.map((segment) => `[${clock(segment.startSeconds)}] ${segment.speaker}: ${segment.text}`).join("\n"),
  };

  let result: { output: unknown; model: string };
  try {
    result = await adapters().llm.extract(input);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const parsed = validateExtraction.safeParse(result.output);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail(`The model's output didn't match the schema: ${issue.path.join(".") || "output"}: ${issue.message}`);
  }

  const attendingIds = new Set(people.attending.map((candidate) => candidate.id));
  const actionItems: StoredActionItem[] = parsed.data.actionItems.map((item) => ({
    text: item.text,
    ownerName: item.owner?.trim() || null,
    ownerPersonId: item.owner?.trim() ? (matchName(item.owner, null, people.roster, attendingIds)?.personId ?? null) : null,
    dueDate: item.dueDate,
  }));
  await db
    .update(extraction)
    .set({
      status: "done",
      summary: parsed.data.summary.trim(),
      decisions: parsed.data.decisions.map((decision) => decision.text),
      actionItems,
      openQuestions: parsed.data.openQuestions.map((question) => question.text),
      topics: parsed.data.topics.map((topic) => ({ name: topic.name, sharePercent: topic.sharePercent })),
      model: result.model,
      extractedAt: now,
      error: null,
    })
    .where(eq(extraction.meetingId, meetingId));
  return "done";
}

/** Takes the meeting for this run, or returns false if it's done, being worked on, or out of attempts. */
async function claim(meetingId: number, now: Date): Promise<boolean> {
  const inserted = await db
    .insert(extraction)
    .values({ meetingId, status: "running", attempts: 1, startedAt: now })
    .onConflictDoNothing()
    .returning({ id: extraction.id });
  if (inserted.length > 0) return true;
  const reclaimed = await db
    .update(extraction)
    .set({ status: "running", attempts: sql`${extraction.attempts} + 1`, startedAt: now, error: null })
    .where(
      and(
        eq(extraction.meetingId, meetingId),
        lt(extraction.attempts, MAX_EXTRACTION_ATTEMPTS),
        or(eq(extraction.status, "failed"), and(eq(extraction.status, "running"), lt(extraction.startedAt, new Date(now.getTime() - STALE_CLAIM_MS)))),
      ),
    )
    .returning({ id: extraction.id });
  return reclaimed.length > 0;
}

/** The roster to resolve owners against, and who was at the meeting (invited or seen in the call). */
async function meetingPeople(meetingId: number) {
  const roster: Candidate[] = await db
    .select({ id: person.id, email: person.email, name: person.name, aliases: person.aliases })
    .from(person)
    .where(and(eq(person.isInternal, true), eq(person.active, true)));
  const invited = await db.select({ id: meetingAttendee.personId }).from(meetingAttendee).where(and(eq(meetingAttendee.meetingId, meetingId), isNotNull(meetingAttendee.personId)));
  const seen = await db.select({ id: meetingParticipant.personId }).from(meetingParticipant).where(and(eq(meetingParticipant.meetingId, meetingId), isNotNull(meetingParticipant.personId)));
  const ids = new Set([...invited, ...seen].map((row) => row.id));
  return { roster, attending: roster.filter((candidate) => ids.has(candidate.id)) };
}

/**
 * Meetings with an unpurged transcript and no finished extraction: new ones, failures with attempts
 * left, and abandoned claims. Called by the calendar cron as the safety net behind the webhook.
 */
export async function extractPendingMeetings(now: Date, limit = PER_RUN_LIMIT) {
  const candidates = await db
    .select({ meetingId: transcript.meetingId })
    .from(transcript)
    .leftJoin(extraction, eq(extraction.meetingId, transcript.meetingId))
    .where(
      and(
        isNull(transcript.purgedAt),
        isNotNull(transcript.segments),
        or(
          isNull(extraction.id),
          and(eq(extraction.status, "failed"), lt(extraction.attempts, MAX_EXTRACTION_ATTEMPTS)),
          and(eq(extraction.status, "running"), lt(extraction.attempts, MAX_EXTRACTION_ATTEMPTS), lt(extraction.startedAt, new Date(now.getTime() - STALE_CLAIM_MS))),
        ),
      ),
    )
    .orderBy(asc(transcript.fetchedAt))
    .limit(limit);

  let extracted = 0;
  const errors: { email: string; message: string }[] = [];
  for (const { meetingId } of candidates) {
    const outcome = await extractMeeting(meetingId, now);
    if (outcome === "done") extracted += 1;
    if (outcome === "failed") {
      const [row] = await db.select({ error: extraction.error }).from(extraction).where(eq(extraction.meetingId, meetingId));
      errors.push({ email: `extraction:meeting ${meetingId}`, message: row?.error ?? "extraction failed" });
    }
  }
  return { extracted, errors };
}

export type ExtractionView =
  | {
      status: "done";
      summary: string;
      decisions: string[];
      actionItems: { text: string; owner: string | null; ownerOnRoster: boolean; dueDate: string | null }[];
      openQuestions: string[];
      topics: { name: string; sharePercent: number }[];
      model: string;
      extractedAt: string;
    }
  | { status: "failed"; error: string; retrying: boolean }
  | { status: "running" | "none" };

/** What the meeting page shows. Owners display under their roster name when they resolved to one. */
export async function extractionFor(meetingId: number): Promise<ExtractionView> {
  const [row] = await db.select().from(extraction).where(eq(extraction.meetingId, meetingId));
  if (!row) return { status: "none" };
  if (row.status === "running") return { status: "running" };
  if (row.status === "failed") {
    const [stored] = await db.select({ purgedAt: transcript.purgedAt }).from(transcript).where(eq(transcript.meetingId, meetingId));
    return { status: "failed", error: row.error ?? "unknown error", retrying: row.attempts < MAX_EXTRACTION_ATTEMPTS && stored !== undefined && stored.purgedAt === null };
  }

  const items = row.actionItems ?? [];
  const ownerIds = items.map((item) => item.ownerPersonId).filter((id): id is number => id !== null);
  const owners = ownerIds.length > 0 ? await db.select({ id: person.id, name: person.name }).from(person).where(inArray(person.id, ownerIds)) : [];
  const ownerName = new Map(owners.map((owner) => [owner.id, owner.name]));
  const totalShare = (row.topics ?? []).reduce((sum, topic) => sum + topic.sharePercent, 0);
  return {
    status: "done",
    summary: row.summary ?? "",
    decisions: row.decisions ?? [],
    actionItems: items.map((item) => {
      const rosterName = item.ownerPersonId !== null ? ownerName.get(item.ownerPersonId) : undefined;
      return { text: item.text, owner: rosterName ?? item.ownerName, ownerOnRoster: rosterName !== undefined, dueDate: item.dueDate };
    }),
    openQuestions: row.openQuestions ?? [],
    // Rough shares from the model rarely sum to exactly 100; scale them so the bar adds up.
    topics: (row.topics ?? []).map((topic) => ({ name: topic.name, sharePercent: totalShare > 0 ? Math.round((topic.sharePercent / totalShare) * 100) : 0 })),
    model: row.model ?? "",
    extractedAt: (row.extractedAt ?? row.startedAt).toISOString(),
  };
}
