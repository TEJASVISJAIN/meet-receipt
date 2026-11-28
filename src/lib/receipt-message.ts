import type { SlackMessage } from "@/adapters/types";
import type { MeetingDetail } from "./meetings";

/**
 * Who a receipt is for decides what it may say (PRD "Visibility"):
 * - attendee: meeting total, scheduled vs actual, decisions, action items, open questions, the poll.
 * - organizer: the same, plus named speaking share and an attendance line with counts, never names.
 * - founder: everything, plus the per-person breakdown and flags.
 * Nobody but founders sees a per-person cost or rate. No audience ever gets a verdict on the meeting.
 */
export type Audience = "attendee" | "organizer" | "founder";

export interface ReceiptData {
  meeting: MeetingDetail;
  /** Minutes of the call as the bot saw it (admitted to call end), when observed. */
  actualMinutes: number | null;
  /** e.g. "started 6 minutes late, 2 people left before the end"; observed meetings only. */
  attendanceLine: string | null;
  timezone: string;
  threshold: number;
  appUrl: string;
}

export const POLL_ACTIONS = [
  { actionId: "poll_worth", value: "worth", label: "Worth it" },
  { actionId: "poll_partly", value: "partly", label: "Partly" },
  { actionId: "poll_not", value: "not", label: "Not worth it" },
] as const;

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dueFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
const context = (text: string) => ({ type: "context", elements: [{ type: "mrkdwn", text }] });
const bullets = (items: string[]) => items.map((item) => `• ${item}`).join("\n");
/** Slack mrkdwn treats these as markup; meeting titles and transcript text are user content. */
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function composeReceipt(data: ReceiptData, audience: Audience, options: { poll: boolean }): SlackMessage {
  const { meeting } = data;
  const when = new Intl.DateTimeFormat("en-US", { timeZone: data.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(meeting.scheduledStart));
  const scheduledMinutes = Math.round((Date.parse(meeting.scheduledEnd) - Date.parse(meeting.scheduledStart)) / 60_000);
  const recorded = meeting.observed && meeting.costActual !== null;
  const total = recorded ? meeting.costActual! : meeting.costScheduled;
  const heading = audience === "founder" ? `Over your ${usd0.format(data.threshold)} threshold: *${escape(meeting.title)}*` : `Receipt for *${escape(meeting.title)}*`;

  const costLine = recorded
    ? `*${usd0.format(total)}* in people's time (scheduled ${usd0.format(meeting.costScheduled)}) · scheduled ${scheduledMinutes} min${data.actualMinutes !== null ? `, actual ${data.actualMinutes} min` : ""}`
    : `*${usd0.format(total)}* in people's time, from the calendar · scheduled ${scheduledMinutes} min`;
  const blocks: unknown[] = [section(`${heading}\n${when}`), section(costLine)];

  const notes: string[] = [];
  if (meeting.botKickedAtMinute !== null) notes.push(`Recording stopped by the team at ${meeting.botKickedAtMinute} minutes, so there's no summary and the cost comes from the calendar.`);
  else if (meeting.botNotAdmitted) notes.push("The recording bot was not admitted, so the cost comes from the calendar.");
  if (notes.length) blocks.push(context(notes.join(" ")));

  if (meeting.botKickedAtMinute === null && !meeting.botNotAdmitted && meeting.botEligible) blocks.push(...outcomeBlocks(meeting.extraction));

  if (audience !== "attendee") {
    if (meeting.speakingShare) {
      const shares = meeting.speakingShare.speakers.map((speaker) => `${speaker.name ? escape(speaker.name) : "Unmatched voices"} ${Math.round(speaker.share)}%`);
      blocks.push(section(`*Speaking share*\n${shares.join(" · ")}`));
      if (meeting.speakingShare.hybridRoomCaveat) blocks.push(context("One name holds most of the speech in a meeting of five or more; a shared room microphone shows up as one speaker."));
    }
    if (data.attendanceLine) blocks.push(section(`*Attendance*\n${data.attendanceLine}`));
  }

  if (audience === "founder") {
    const lines = meeting.attendees
      .filter((line) => line.internal)
      .map((line) => {
        const minutes = recorded && line.actualMinutes !== null ? line.actualMinutes : line.scheduledMinutes;
        const cost = recorded && line.costActual !== null ? line.costActual : line.costScheduled;
        return `${escape(line.name ?? line.email)}: ${minutes} min × ${usd2.format(line.rateSnapshot)}/hr = ${usd2.format(cost)}${line.estimated ? " (estimated rate)" : ""}`;
      });
    blocks.push(section(`*Breakdown*\n${bullets(lines)}`));
    const flags = founderFlags(meeting);
    if (flags.length) blocks.push(section(`*Flags*\n${bullets(flags)}`));
  }

  if (options.poll) {
    blocks.push(section("*Was this meeting worth your time?* Anonymous; results show once three people answer."));
    blocks.push({
      type: "actions",
      block_id: `poll:${meeting.id}`,
      elements: POLL_ACTIONS.map((action) => ({ type: "button", action_id: action.actionId, value: action.value, text: { type: "plain_text", text: action.label } })),
    });
  }
  if (audience === "founder") blocks.push(context(`<${data.appUrl}/meetings/${meeting.id}|Open the meeting in Meet Receipt>`));

  return { text: `${audience === "founder" ? "Over threshold" : "Receipt"}: ${meeting.title}, ${usd0.format(total)}`, blocks };
}

function outcomeBlocks(extraction: MeetingDetail["extraction"]): unknown[] {
  if (extraction.status !== "done") return [context("Decisions and action items aren't available for this meeting.")];
  const blocks: unknown[] = [section(escape(extraction.summary))];
  if (extraction.decisions.length) blocks.push(section(`*Decisions*\n${bullets(extraction.decisions.map(escape))}`));
  if (extraction.actionItems.length) {
    const items = extraction.actionItems.map(
      (item) => `${escape(item.text)} — ${item.owner ? escape(item.owner) : "no owner"}${item.dueDate ? `, due ${dueFormat.format(new Date(`${item.dueDate}T00:00:00Z`))}` : ""}`,
    );
    blocks.push(section(`*Action items*\n${bullets(items)}`));
  }
  if (extraction.openQuestions.length) blocks.push(section(`*Open questions*\n${bullets(extraction.openQuestions.map(escape))}`));
  return blocks;
}

function founderFlags(meeting: MeetingDetail): string[] {
  const flags: string[] = [];
  if (meeting.botKickedAtMinute !== null) flags.push(`Bot removed by the team at ${meeting.botKickedAtMinute} minutes`);
  if (meeting.botNotAdmitted) flags.push("Bot not admitted from the waiting room");
  if (meeting.unrecognizedParticipant) flags.push("Someone in the call isn't matched to the roster yet");
  if (meeting.estimated) flags.push("Some rates are estimated (people without a rate band)");
  if (!meeting.observed) flags.push("Scheduled, not observed: cost from the calendar");
  return flags;
}

/**
 * The organizer's attendance line, in counts only. "Started" is when more than half of the people who
 * came had joined; "left early" is a last leave more than five minutes before the call ended.
 */
export function attendanceLine(people: { firstJoin: Date; lastLeave: Date }[], scheduledStart: Date, scheduledEnd: Date, callEnd: Date): string | null {
  if (people.length === 0) return null;
  const joins = people.map((entry) => entry.firstJoin.getTime()).sort((a, b) => a - b);
  const startedAt = joins[Math.floor(people.length / 2)];
  const lateBy = Math.round((startedAt - scheduledStart.getTime()) / 60_000);
  const leftEarly = people.filter((entry) => callEnd.getTime() - entry.lastLeave.getTime() > 5 * 60_000).length;
  const overBy = Math.round((callEnd.getTime() - scheduledEnd.getTime()) / 60_000);

  const parts = [lateBy >= 2 ? `started ${lateBy} minutes late` : "started on time"];
  if (overBy >= 2) parts.push(`ran ${overBy} minutes over`);
  parts.push(leftEarly === 0 ? "everyone stayed to the end" : `${leftEarly} ${leftEarly === 1 ? "person" : "people"} left before the end`);
  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
