import { and, count, eq, isNull, lte } from "drizzle-orm";
import { adapters } from "@/adapters";
import { db } from "@/db/client";
import { alert, meeting, person, poll, pollResponse, pollVote, type PollValue } from "@/db/schema";

export const POLL_HOURS = 24;
/** Below this many answers the aggregate stays hidden, so no single vote can be inferred. */
export const MIN_RESPONSES_TO_SHOW = 3;
const LABEL: Record<PollValue, string> = { worth: "worth it", partly: "partly", not: "not worth it" };

/** Opens the meeting's poll when its first receipt with buttons goes out; later receipts don't extend it. */
export async function openPoll(meetingId: number, now: Date) {
  await db
    .insert(poll)
    .values({ meetingId, openedAt: now, closesAt: new Date(now.getTime() + POLL_HOURS * 3_600_000) })
    .onConflictDoNothing();
}

export type VoteOutcome = "recorded" | "already_answered" | "closed" | "not_invited";

/**
 * Records one answer. The response row (who) and the vote row (what) are written in one transaction,
 * and the vote row carries nothing that points back at the person. A second click finds the response
 * already there and writes nothing.
 */
export async function recordVote(meetingId: number, slackUserId: string, value: PollValue, now: Date): Promise<VoteOutcome> {
  const [open] = await db.select().from(poll).where(eq(poll.meetingId, meetingId));
  if (!open || open.closedAt || open.closesAt <= now) return "closed";

  const [voter] = await db.select({ id: person.id, email: person.email }).from(person).where(eq(person.slackUserId, slackUserId));
  if (!voter) return "not_invited";
  const [invited] = await db
    .select({ id: alert.id })
    .from(alert)
    .where(and(eq(alert.meetingId, meetingId), eq(alert.recipientEmail, voter.email), eq(alert.withPoll, true)));
  if (!invited) return "not_invited";

  return db.transaction(async (tx) => {
    const responded = await tx.insert(pollResponse).values({ meetingId, personId: voter.id, respondedAt: now }).onConflictDoNothing().returning({ id: pollResponse.id });
    if (responded.length === 0) return "already_answered";
    await tx.insert(pollVote).values({ meetingId, value });
    return "recorded";
  });
}

export interface PollView {
  status: "open" | "closed";
  closesAt: string;
  responses: number;
  /** Counts per answer; null until three people have answered. Individual votes are never shown. */
  aggregate: Record<PollValue, number> | null;
}

export async function pollFor(meetingId: number, now: Date = new Date()): Promise<PollView | null> {
  const [row] = await db.select().from(poll).where(eq(poll.meetingId, meetingId));
  if (!row) return null;
  const [{ responses }] = await db.select({ responses: count() }).from(pollResponse).where(eq(pollResponse.meetingId, meetingId));
  return {
    status: row.closedAt || row.closesAt <= now ? "closed" : "open",
    closesAt: row.closesAt.toISOString(),
    responses,
    aggregate: responses >= MIN_RESPONSES_TO_SHOW ? await tally(meetingId) : null,
  };
}

async function tally(meetingId: number): Promise<Record<PollValue, number>> {
  const rows = await db.select({ value: pollVote.value, votes: count() }).from(pollVote).where(eq(pollVote.meetingId, meetingId)).groupBy(pollVote.value);
  const result: Record<PollValue, number> = { worth: 0, partly: 0, not: 0 };
  for (const row of rows) result[row.value] = row.votes;
  return result;
}

export function aggregateLine(aggregate: Record<PollValue, number>): string {
  return (Object.keys(LABEL) as PollValue[]).map((value) => `${aggregate[value]} ${LABEL[value]}`).join(" · ");
}

/**
 * Closes polls past their 24 hours. With three or more answers, the result is posted in the thread of
 * every receipt that carried the poll; with fewer, nothing is posted, so no small vote is exposed.
 */
export async function closeExpiredPolls(now: Date): Promise<{ closed: number; posted: number; errors: { email: string; message: string }[] }> {
  const due = await db.select().from(poll).where(and(isNull(poll.closedAt), lte(poll.closesAt, now)));
  let posted = 0;
  const errors: { email: string; message: string }[] = [];
  for (const row of due) {
    // Claim first so an overlapping run can't post twice.
    const claimed = await db.update(poll).set({ closedAt: now }).where(and(eq(poll.id, row.id), isNull(poll.closedAt))).returning({ id: poll.id });
    if (claimed.length === 0) continue;
    const view = await pollFor(row.meetingId, now);
    if (!view?.aggregate) continue;
    const [{ title }] = await db.select({ title: meeting.title }).from(meeting).where(eq(meeting.id, row.meetingId));
    const text = `The poll on *${title}* has closed. ${view.responses} people answered: ${aggregateLine(view.aggregate)}.`;
    const threads = await db
      .select({ email: alert.recipientEmail, channel: alert.slackChannel, ts: alert.slackTs })
      .from(alert)
      .where(and(eq(alert.meetingId, row.meetingId), eq(alert.withPoll, true)));
    for (const thread of threads) {
      if (!thread.channel || !thread.ts) continue;
      try {
        await adapters().slack.postInThread(thread.channel, thread.ts, { text });
        posted += 1;
      } catch (error) {
        errors.push({ email: thread.email, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return { closed: due.length, posted, errors };
}
