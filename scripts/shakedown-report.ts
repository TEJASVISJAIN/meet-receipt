/**
 * The shakedown numbers for SETUP.md: did bots get admitted, did names match, did each test meeting
 * produce receipts, poll answers and a place in a digest.
 *   pnpm shakedown:report --since 2026-12-01 [--until 2026-12-15] [--title "Meet Receipt test"]
 * Point DATABASE_URL at production (vercel env pull) to report on the real run. Prints Markdown.
 */
import { and, asc, count, desc, eq, gte, inArray, like, lt } from "drizzle-orm";
import { db } from "@/db/client";
import { alert, bot, digestRun, extraction, meeting, meetingParticipant, poll, pollResponse } from "@/db/schema";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const pct = (part: number, whole: number) => (whole === 0 ? "n/a" : `${Math.round((part / whole) * 100)}%`);

async function main() {
  const since = arg("since");
  if (!since || Number.isNaN(Date.parse(since))) {
    console.error('Usage: pnpm shakedown:report --since YYYY-MM-DD [--until YYYY-MM-DD] [--title "Daily test"]');
    process.exit(1);
  }
  const from = new Date(`${since}T00:00:00Z`);
  const to = arg("until") ? new Date(`${arg("until")}T23:59:59Z`) : new Date();
  const title = arg("title");

  const filters = [gte(meeting.scheduledStart, from), lt(meeting.scheduledStart, to), eq(meeting.cancelled, false)];
  if (title) filters.push(like(meeting.title, `%${title}%`));
  const meetings = await db.select().from(meeting).where(and(...filters)).orderBy(asc(meeting.scheduledStart));
  const ids = meetings.map((row) => row.id);
  const none = [-1];

  const bots = await db.select().from(bot).where(inArray(bot.meetingId, ids.length ? ids : none)).orderBy(desc(bot.id));
  const latestBot = new Map<number, (typeof bots)[number]>();
  for (const row of bots) if (!latestBot.has(row.meetingId)) latestBot.set(row.meetingId, row);
  const ran = [...latestBot.values()].filter((row) => row.status !== "cancelled" && row.status !== "scheduled");
  const admitted = ran.filter((row) => row.admittedAt !== null);
  const notAdmitted = meetings.filter((row) => row.botNotAdmitted).length;
  const kicked = meetings.filter((row) => row.botKickedAtMinute !== null).length;
  const fatal = ran.filter((row) => row.status === "fatal").length;
  const errors = bots.filter((row) => row.processingError).map((row) => `${row.recallBotId}: ${row.processingError}`);

  const participants = await db.select().from(meetingParticipant).where(inArray(meetingParticipant.meetingId, ids.length ? ids : none));
  const internal = participants.filter((row) => row.matchStatus !== "external");
  const auto = internal.filter((row) => row.matchStatus === "matched" && row.matchMethod !== "manual");
  const manual = internal.filter((row) => row.matchMethod === "manual" && row.matchStatus === "matched");
  const unmatched = internal.filter((row) => row.matchStatus === "unmatched");
  const byMethod = ["email", "exact", "alias", "fuzzy"].map((method) => `${method} ${auto.filter((row) => row.matchMethod === method).length}`).join(", ");

  const receipts = await db
    .select({ meetingId: alert.meetingId, type: alert.type, sent: count() })
    .from(alert)
    .where(and(inArray(alert.meetingId, ids.length ? ids : none), inArray(alert.type, ["receipt_attendee", "receipt_organizer", "founder_cost_alert"])))
    .groupBy(alert.meetingId, alert.type);
  const pollRecipients = await db.select({ meetingId: alert.meetingId, sent: count() }).from(alert).where(and(inArray(alert.meetingId, ids.length ? ids : none), eq(alert.withPoll, true))).groupBy(alert.meetingId);
  const answers = await db.select({ meetingId: pollResponse.meetingId, answered: count() }).from(pollResponse).where(inArray(pollResponse.meetingId, ids.length ? ids : none)).groupBy(pollResponse.meetingId);
  const polls = new Set((await db.select({ meetingId: poll.meetingId }).from(poll).where(inArray(poll.meetingId, ids.length ? ids : none))).map((row) => row.meetingId));
  const extractions = new Map((await db.select({ meetingId: extraction.meetingId, status: extraction.status }).from(extraction).where(inArray(extraction.meetingId, ids.length ? ids : none))).map((row) => [row.meetingId, row.status]));
  const digests = await db.select().from(digestRun).where(gte(digestRun.periodEnd, from));
  const inDigest = (start: Date) => digests.some((run) => run.periodStart <= start && start < run.periodEnd);

  const lines: string[] = [];
  lines.push(`## Shakedown ${since} to ${to.toISOString().slice(0, 10)}${title ? ` (meetings titled "${title}")` : ""}`, "");
  lines.push(`- Meetings: ${meetings.length}, of which bot-eligible ${meetings.filter((row) => row.botEligible).length}`);
  lines.push(`- **Admit rate:** ${admitted.length} of ${ran.length} bots that tried to join were admitted (${pct(admitted.length, ran.length)}). Not admitted ${notAdmitted}, removed by the team ${kicked}, failed to join ${fatal}.`);
  lines.push(`- **Name matching:** ${internal.length} people seen in calls. Matched automatically ${auto.length} (${pct(auto.length, internal.length)}: ${byMethod}), matched by a founder ${manual.length}, still unmatched ${unmatched.length}. Spot-check automatic matches on the meeting pages: a wrong match looks like a right one here.`);
  lines.push(`- Processing: ${bots.filter((row) => row.mediaDeletedAt).length} recordings fully processed and deleted at Recall; ${errors.length} with an error recorded.`);
  lines.push(`- Digests sent covering this range: ${digests.length}`, "");
  lines.push("| Date | Meeting | Bot | Receipts | Poll answers | Extraction | In a digest |", "|---|---|---|---|---|---|---|");
  for (const row of meetings) {
    const latest = latestBot.get(row.id);
    const botCell = !latest ? "no bot" : row.botNotAdmitted ? "not admitted" : row.botKickedAtMinute !== null ? `removed at ${row.botKickedAtMinute} min` : latest.status;
    const sent = receipts.filter((entry) => entry.meetingId === row.id).reduce((sum, entry) => sum + entry.sent, 0);
    const offered = pollRecipients.find((entry) => entry.meetingId === row.id)?.sent ?? 0;
    const answered = answers.find((entry) => entry.meetingId === row.id)?.answered ?? 0;
    lines.push(
      `| ${row.scheduledStart.toISOString().slice(0, 10)} | ${row.title.replace(/\|/g, "/")} | ${botCell} | ${sent} | ${polls.has(row.id) ? `${answered} of ${offered}` : "no poll"} | ${extractions.get(row.id) ?? "none"} | ${inDigest(row.scheduledStart) ? "yes" : "not yet"} |`,
    );
  }
  if (errors.length) lines.push("", "Processing errors:", ...errors.map((entry) => `- ${entry}`));
  console.log(lines.join("\n"));
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
