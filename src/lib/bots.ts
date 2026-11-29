import { and, desc, eq, gt, inArray, lt, lte } from "drizzle-orm";
import { adapters } from "@/adapters";
import { db } from "@/db/client";
import { runAfterResponse } from "./background";
import { alert, bot, meeting, person, type BotStatus } from "@/db/schema";
import { getSettings } from "./settings";

const MINUTE = 60_000;
/** Recall only guarantees scheduled bots booked at least 10 minutes ahead. */
const MIN_LEAD_MS = 10 * MINUTE;
const JOIN_BEFORE_START_MS = 1 * MINUTE;
const LOOKAHEAD_MS = 14 * 24 * 60 * MINUTE;
export const RECALL_RETENTION_HOURS = 168;

const joinTimeFor = (start: Date) => new Date(start.getTime() - JOIN_BEFORE_START_MS);

/** Bots that are running or ran: a meeting with one of these never gets another. */
const LIVE_OR_FINISHED: BotStatus[] = ["scheduled", "joining", "waiting_room", "in_call", "call_ended", "done", "fatal"];

export interface ReconcileResult {
  created: number;
  cancelled: number;
  errors: { email: string; message: string }[];
}

/**
 * Makes Recall match the calendar: one scheduled bot per upcoming bot-eligible meeting, joining a
 * minute before start; bots for meetings that stopped being eligible, moved, or were cancelled are
 * deleted while they are still only scheduled. Pass meeting ids to limit the scope.
 */
export async function reconcileBots(now: Date, onlyMeetingIds?: number[]): Promise<ReconcileResult> {
  const result: ReconcileResult = { created: 0, cancelled: 0, errors: [] };
  const scope = onlyMeetingIds ? inArray(meeting.id, onlyMeetingIds.length ? onlyMeetingIds : [-1]) : undefined;

  // 1. Cancel scheduled bots whose meeting no longer wants exactly this bot.
  const scheduled = await db
    .select({ bot, meeting })
    .from(bot)
    .innerJoin(meeting, eq(bot.meetingId, meeting.id))
    .where(and(eq(bot.status, "scheduled"), gt(bot.joinAt, now), scope));
  for (const { bot: row, meeting: target } of scheduled) {
    const stillWanted =
      target.botEligible &&
      !target.cancelled &&
      target.meetUrl === row.meetingUrl &&
      joinTimeFor(target.scheduledStart).getTime() === row.joinAt.getTime();
    if (stillWanted) continue;
    try {
      await adapters().recall.deleteBot(row.recallBotId);
      await db.update(bot).set({ status: "cancelled", updatedAt: now }).where(eq(bot.id, row.id));
      result.cancelled += 1;
    } catch (error) {
      result.errors.push({ email: `bot:${row.recallBotId}`, message: errorMessage(error) });
    }
  }

  // 2. Schedule a bot for each eligible upcoming meeting that has none.
  const wanted = await db
    .select()
    .from(meeting)
    .where(
      and(
        eq(meeting.botEligible, true),
        eq(meeting.cancelled, false),
        gt(meeting.scheduledStart, new Date(now.getTime() + MIN_LEAD_MS)),
        lte(meeting.scheduledStart, new Date(now.getTime() + LOOKAHEAD_MS)),
        scope,
      ),
    );
  if (wanted.length === 0) return result;
  const covered = new Set(
    (await db.select({ meetingId: bot.meetingId }).from(bot).where(and(inArray(bot.meetingId, wanted.map((row) => row.id)), inArray(bot.status, LIVE_OR_FINISHED)))).map(
      (row) => row.meetingId,
    ),
  );
  const { botName, consentText } = await getSettings();
  for (const target of wanted) {
    if (covered.has(target.id) || !target.meetUrl) continue;
    const joinAt = joinTimeFor(target.scheduledStart);
    try {
      const created = await adapters().recall.createBot({
        meetingUrl: target.meetUrl,
        joinAt: joinAt.toISOString(),
        botName,
        consentMessage: consentText,
        metadata: { meetingId: String(target.id) },
        recording: { transcript: true, participantEvents: true, video: false },
        retentionHours: RECALL_RETENTION_HOURS,
      });
      await db.insert(bot).values({ meetingId: target.id, recallBotId: created.id, meetingUrl: target.meetUrl, joinAt, createdAt: now, updatedAt: now });
      result.created += 1;
    } catch (error) {
      result.errors.push({ email: `meeting:${target.id}`, message: errorMessage(error) });
    }
  }
  return result;
}

// ---- Status webhooks ----

const STATUS_FOR_EVENT: Record<string, BotStatus> = {
  "bot.joining_call": "joining",
  "bot.in_waiting_room": "waiting_room",
  "bot.in_call_not_recording": "in_call",
  "bot.recording_permission_allowed": "in_call",
  "bot.in_call_recording": "in_call",
  "bot.call_ended": "call_ended",
  "bot.done": "done",
  "bot.fatal": "fatal",
};

const RANK: Record<BotStatus, number> = { scheduled: 0, joining: 1, waiting_room: 2, in_call: 3, call_ended: 4, done: 5, fatal: 5, cancelled: 6 };

const NOT_ADMITTED = new Set(["timeout_exceeded_waiting_room", "call_ended_by_platform_waiting_room_timeout", "bot_kicked_from_waiting_room"]);
const KICKED = "bot_kicked_from_call";

export interface BotStatusEvent {
  event: string;
  recallBotId: string;
  subCode: string | null;
  at: Date;
}

/**
 * Catches up on status webhooks that never arrived (an endpoint not subscribed to every event, or a
 * delivery that failed for good): asks Recall for the history of any bot that should be finished by now and
 * replays it. Replaying is safe because applyBotStatus never moves a bot backwards.
 */
export async function catchUpBotStatuses(now: Date): Promise<{ updated: number; errors: { email: string; message: string }[] }> {
  const stuck = await db
    .select({ recallBotId: bot.recallBotId, status: bot.status })
    .from(bot)
    .innerJoin(meeting, eq(meeting.id, bot.meetingId))
    .where(and(inArray(bot.status, ["joining", "waiting_room", "in_call", "call_ended"]), lt(meeting.scheduledStart, new Date(now.getTime() - 5 * MINUTE))));
  let updated = 0;
  const errors: { email: string; message: string }[] = [];
  for (const row of stuck) {
    try {
      const history = await adapters().recall.getStatusChanges(row.recallBotId);
      for (const change of history) {
        const outcome = await applyBotStatus({ event: `bot.${change.code}`, recallBotId: row.recallBotId, subCode: change.subCode, at: new Date(change.at) }, now);
        if (outcome === "applied") updated += 1;
      }
    } catch (error) {
      errors.push({ email: `bot:${row.recallBotId}`, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { updated, errors };
}

/** Applies one status webhook. Out-of-order or repeated events never move a bot backwards. */
export async function applyBotStatus(change: BotStatusEvent, now: Date): Promise<"applied" | "ignored"> {
  const next = STATUS_FOR_EVENT[change.event];
  if (!next) return "ignored";
  const [row] = await db.select().from(bot).where(eq(bot.recallBotId, change.recallBotId));
  if (!row || RANK[next] <= RANK[row.status] || row.status === "cancelled") return "ignored";

  const update: Partial<typeof bot.$inferInsert> = { status: next, updatedAt: now };
  if (next === "in_call" && !row.admittedAt) update.admittedAt = change.at;
  if (next === "call_ended" || next === "fatal") {
    update.callEndedAt = change.at;
    update.endSubCode = change.subCode;
  }
  await db.update(bot).set(update).where(eq(bot.id, row.id));

  if (next === "call_ended" && change.subCode === KICKED) {
    const since = row.admittedAt ?? (await db.select({ start: meeting.scheduledStart }).from(meeting).where(eq(meeting.id, row.meetingId)))[0].start;
    const minute = Math.max(0, Math.floor((change.at.getTime() - since.getTime()) / MINUTE));
    await db.update(meeting).set({ botKickedAtMinute: minute }).where(eq(meeting.id, row.meetingId));
  }
  if (next === "call_ended" && change.subCode && NOT_ADMITTED.has(change.subCode)) {
    await db.update(meeting).set({ botNotAdmitted: true }).where(eq(meeting.id, row.meetingId));
  }
  if (next === "waiting_room") await nudgeOrganizer(row.meetingId, now);
  if (next === "done" || next === "fatal") {
    // Best effort: a failure is recorded on the bot and retried by the calendar cron.
    const { processFinishedBot } = await import("./attendance");
    await processFinishedBot(row.recallBotId, now);
    // The model call can take a minute; extraction and receipts run after Recall gets its response.
    const meetingId = row.meetingId;
    runAfterResponse(async () => {
      const { extractMeeting } = await import("./extraction");
      await extractMeeting(meetingId, new Date());
      const { sendReceipts } = await import("./receipts");
      await sendReceipts(new Date(), [meetingId]);
    });
  }
  return "applied";
}

/** One line to the organizer: the bot is waiting to be let in. Sent at most once per meeting. */
async function nudgeOrganizer(meetingId: number, now: Date) {
  const [target] = await db.select().from(meeting).where(eq(meeting.id, meetingId));
  if (!target?.organizerEmail) return;
  const [organizer] = await db.select().from(person).where(eq(person.email, target.organizerEmail));
  if (!organizer?.slackUserId || !organizer.isInternal) return;
  const [already] = await db.select({ id: alert.id }).from(alert).where(and(eq(alert.type, "bot_admit_nudge"), eq(alert.meetingId, meetingId)));
  if (already) return;

  const { botName } = await getSettings();
  await adapters().slack.sendDm(organizer.slackUserId, {
    text: `"${botName}" is in the waiting room for *${target.title}*. Admit it if you'd like a receipt for this meeting.`,
  });
  await db.insert(alert).values({ meetingId, seriesId: target.seriesId, type: "bot_admit_nudge", recipientEmail: organizer.email, slackUserId: organizer.slackUserId, cost: 0, sentAt: now });
}

export async function latestBotFor(meetingId: number) {
  const [row] = await db.select().from(bot).where(eq(bot.meetingId, meetingId)).orderBy(desc(bot.id)).limit(1);
  return row ?? null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

