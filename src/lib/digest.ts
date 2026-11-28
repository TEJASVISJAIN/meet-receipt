import { and, count, eq, gte, inArray, lt } from "drizzle-orm";
import { adapters } from "@/adapters";
import type { SlackMessage } from "@/adapters/types";
import { db } from "@/db/client";
import { digestRun, meeting, person, poll, pollResponse, pollVote, type PollValue } from "@/db/schema";
import { MIN_RESPONSES_TO_SHOW, aggregateLine } from "./poll";
import { listSeries } from "./series";
import { getSettings, type OrgSettings } from "./settings";
import { listTodos } from "./todos";
import { addDays, zonedParts, zonedTimeToUtc } from "./zoned-time";

const DAY = 86_400_000;
/** A digest whose send time passed more than this long ago is skipped rather than sent late. */
const LATE_LIMIT_MS = DAY;
export const THRESHOLD_CHOICES = [250, 500, 1000, 2000, 5000];
const LIST_LIMIT = 8;

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
const context = (text: string) => ({ type: "context", elements: [{ type: "mrkdwn", text }] });
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const effectiveCost = (row: typeof meeting.$inferSelect) => (row.observed && row.costActual !== null ? row.costActual : row.costScheduled);

export interface DigestPeriod {
  start: Date;
  end: Date;
  /** When this period's digest was due. */
  sendAt: Date;
}

/**
 * The digest due now, if any: the most recent digest day and time in the org's timezone that has
 * passed, as long as it passed less than a day ago. The period is the seven days before that
 * digest day, midnight to midnight in the org's timezone.
 */
export function dueDigestPeriod(now: Date, settings: Pick<OrgSettings, "digestDay" | "digestTime" | "timezone">): DigestPeriod | null {
  const [hour, minute] = settings.digestTime.split(":").map(Number);
  const today = zonedParts(now, settings.timezone);
  for (let back = 0; back < 7; back += 1) {
    const date = addDays(today.year, today.month, today.day, -back);
    const weekday = zonedParts(zonedTimeToUtc(date.year, date.month, date.day, 12, 0, settings.timezone), settings.timezone).weekday;
    if (weekday !== settings.digestDay) continue;
    const sendAt = zonedTimeToUtc(date.year, date.month, date.day, hour, minute, settings.timezone);
    if (sendAt > now) return null; // today is digest day but it isn't time yet
    if (now.getTime() - sendAt.getTime() > LATE_LIMIT_MS) return null;
    const weekBefore = addDays(date.year, date.month, date.day, -7);
    return {
      start: zonedTimeToUtc(weekBefore.year, weekBefore.month, weekBefore.day, 0, 0, settings.timezone),
      end: zonedTimeToUtc(date.year, date.month, date.day, 0, 0, settings.timezone),
      sendAt,
    };
  }
  return null;
}

async function meetingsBetween(start: Date, end: Date) {
  return db
    .select()
    .from(meeting)
    .where(and(eq(meeting.isPriced, true), eq(meeting.cancelled, false), gte(meeting.scheduledStart, start), lt(meeting.scheduledStart, end)));
}

/** Everything the digest says, as data; `composeDigest` turns it into a Slack message. */
export async function digestContents(period: DigestPeriod, now: Date) {
  const settings = await getSettings();
  const week = await meetingsBetween(period.start, period.end);
  const weekBefore = await meetingsBetween(new Date(period.start.getTime() - 7 * DAY), period.start);
  const quarter = await meetingsBetween(new Date(period.end.getTime() - 90 * DAY), period.end);
  const total = week.reduce((sum, row) => sum + effectiveCost(row), 0);
  const totalBefore = weekBefore.reduce((sum, row) => sum + effectiveCost(row), 0);

  const series = (await listSeries(now)).filter((entry) => !entry.ended && entry.annualRunRate > 0).sort((a, b) => b.annualRunRate - a.annualRunRate);
  const quarterTotal = quarter.reduce((sum, row) => sum + effectiveCost(row), 0);
  const topFiveSeriesIds = new Set(series.slice(0, 5).map((entry) => entry.id));
  const topFiveShare = quarterTotal > 0 ? quarter.filter((row) => row.seriesId && topFiveSeriesIds.has(row.seriesId)).reduce((sum, row) => sum + effectiveCost(row), 0) / quarterTotal : 0;

  const gaps = week
    .filter((row) => row.observed && row.costActual !== null && Math.abs(row.costActual - row.costScheduled) >= 1)
    .map((row) => ({ id: row.id, title: row.title, start: row.scheduledStart, scheduled: row.costScheduled, actual: row.costActual!, gap: row.costActual! - row.costScheduled }))
    .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))
    .slice(0, 3);

  const rated = await lowestRated(week.map((row) => row.id));
  const todos = await listTodos();
  const unmatchedNames = [...new Set(todos.unmatchedNames.map((row) => row.displayName))];

  return {
    period,
    timezone: settings.timezone,
    threshold: settings.alertThreshold,
    total,
    totalBefore,
    meetingCount: week.length,
    observedCount: week.filter((row) => row.observed).length,
    quarterTotal,
    topFiveShare,
    topMeetings: [...week].sort((a, b) => effectiveCost(b) - effectiveCost(a)).slice(0, 5).map((row) => ({ id: row.id, title: row.title, start: row.scheduledStart, cost: effectiveCost(row), observed: row.observed })),
    topSeries: series.slice(0, 3).map((entry) => ({ id: entry.id, title: entry.title, annualRunRate: entry.annualRunRate, trend: entry.trend })),
    gaps,
    lowestRated: rated,
    unassignedPeople: todos.unassignedPeople.map((entry) => entry.name),
    unmatchedNames,
  };
}

/** Meetings from the week whose poll has enough answers to show, least well rated first. */
async function lowestRated(meetingIds: number[]) {
  if (meetingIds.length === 0) return [];
  const responses = await db
    .select({ meetingId: pollResponse.meetingId, responses: count() })
    .from(pollResponse)
    .innerJoin(poll, eq(poll.meetingId, pollResponse.meetingId))
    .where(inArray(pollResponse.meetingId, meetingIds))
    .groupBy(pollResponse.meetingId);
  const shown = responses.filter((row) => row.responses >= MIN_RESPONSES_TO_SHOW);
  if (shown.length === 0) return [];
  const votes = await db
    .select({ meetingId: pollVote.meetingId, value: pollVote.value, votes: count() })
    .from(pollVote)
    .where(inArray(pollVote.meetingId, shown.map((row) => row.meetingId)))
    .groupBy(pollVote.meetingId, pollVote.value);
  const titles = new Map((await db.select({ id: meeting.id, title: meeting.title }).from(meeting).where(inArray(meeting.id, shown.map((row) => row.meetingId)))).map((row) => [row.id, row.title]));
  return shown
    .map((row) => {
      const aggregate: Record<PollValue, number> = { worth: 0, partly: 0, not: 0 };
      for (const vote of votes.filter((entry) => entry.meetingId === row.meetingId)) aggregate[vote.value] = vote.votes;
      const score = (aggregate.worth + aggregate.partly / 2) / row.responses;
      return { id: row.meetingId, title: titles.get(row.meetingId) ?? "", responses: row.responses, aggregate, score };
    })
    .sort((a, b) => a.score - b.score)
    .slice(0, 3);
}

type Contents = Awaited<ReturnType<typeof digestContents>>;

/** "(5 → 7 people)" from average head counts, rounded to whole people; nothing if unchanged once rounded. */
function headcountChange(before: number | null, now: number | null): string {
  if (before === null || now === null || Math.round(before) === Math.round(now)) return "";
  return ` (${Math.round(before)} → ${Math.round(now)} people)`;
}

function listOrEmpty(heading: string, lines: string[], empty: string) {
  return section(`*${heading}*\n${lines.length ? lines.join("\n") : `_${empty}_`}`);
}

function names(list: string[]) {
  const shown = list.slice(0, LIST_LIMIT).map(escape).join(", ");
  return list.length > LIST_LIMIT ? `${shown} and ${list.length - LIST_LIMIT} more` : shown;
}

export function composeDigest(contents: Contents, appUrl: string, note?: string): SlackMessage {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: contents.timezone, weekday: "short", month: "short", day: "numeric" });
  const lastDay = new Date(contents.period.end.getTime() - 1);
  const historicalOnly = contents.meetingCount > 0 && contents.observedCount === 0;
  const change = contents.totalBefore > 0 ? Math.round(((contents.total - contents.totalBefore) / contents.totalBefore) * 100) : null;

  const headline = [
    `*Your team spent ${usd0.format(contents.total)} in meetings last week* (${day.format(contents.period.start)} to ${day.format(lastDay)}), across ${contents.meetingCount} priced meetings.`,
    change === null ? null : change === 0 ? "Same as the week before." : `${change > 0 ? "Up" : "Down"} ${Math.abs(change)}% on the week before.`,
  ]
    .filter(Boolean)
    .join(" ");
  const basis = historicalOnly
    ? "Scheduled, not observed: every figure this week comes from calendars, none from a recording."
    : `${contents.observedCount} of ${contents.meetingCount} meetings were recorded and use actual attendance; the rest use the calendar.`;

  const blocks: unknown[] = [section(headline), context(basis)];
  if (contents.quarterTotal > 0) {
    blocks.push(
      section(`Last 90 days: about ${usd0.format(contents.quarterTotal)}${contents.topFiveShare > 0 ? `, and the five biggest recurring series account for ${Math.round(contents.topFiveShare * 100)}% of it` : ""}.`),
    );
  }

  blocks.push(
    listOrEmpty(
      "Most expensive meetings",
      contents.topMeetings.map((row, index) => `${index + 1}. <${appUrl}/meetings/${row.id}|${escape(row.title)}> · ${day.format(row.start)} · ${usd0.format(row.cost)}${row.observed ? "" : " (scheduled)"}`),
      "No priced meetings last week.",
    ),
    listOrEmpty(
      "Recurring series by yearly run rate",
      contents.topSeries.map((entry) => {
        const trend =
          entry.trend.direction === "new"
            ? "new"
            : entry.trend.costChange === null || entry.trend.direction === "flat"
              ? "flat month over month"
              : `${entry.trend.direction === "up" ? "▲" : "▼"} ${Math.abs(Math.round(entry.trend.costChange * 100))}% month over month${headcountChange(entry.trend.attendeesBefore, entry.trend.attendeesNow)}`;
        return `• <${appUrl}/series/${encodeURIComponent(entry.id)}|${escape(entry.title)}> · ${usd0.format(entry.annualRunRate)}/yr · ${trend}`;
      }),
      "No recurring series yet.",
    ),
    listOrEmpty(
      "Biggest gaps between scheduled and actual",
      contents.gaps.map((row) => `• <${appUrl}/meetings/${row.id}|${escape(row.title)}> · ${day.format(row.start)} · ${usd0.format(row.actual)} actual vs ${usd0.format(row.scheduled)} scheduled (${row.gap > 0 ? "+" : "−"}${usd0.format(Math.abs(row.gap))})`),
      historicalOnly || contents.observedCount === 0 ? "No recorded meetings last week, so no actuals to compare." : "Recorded meetings ran to schedule.",
    ),
    listOrEmpty(
      "Rated by the people in them, lowest first",
      contents.lowestRated.map((row) => `• <${appUrl}/meetings/${row.id}|${escape(row.title)}> · ${aggregateLine(row.aggregate)} (${row.responses} answers)`),
      "No meeting last week reached three poll answers.",
    ),
    listOrEmpty("People without a rate band", contents.unassignedPeople.length ? [`${names(contents.unassignedPeople)}: priced at the median rate until you set one.`] : [], "Everyone has a band."),
    listOrEmpty("Names from calls that match nobody", contents.unmatchedNames.length ? [`${names(contents.unmatchedNames)}. Match them on the meeting page and they're remembered.`] : [], "Every name is matched."),
  );

  const choices = [...new Set([...THRESHOLD_CHOICES, contents.threshold])].sort((a, b) => a - b);
  const option = (value: number) => ({ text: { type: "plain_text", text: `${usd0.format(value)} per meeting` }, value: String(value) });
  blocks.push({
    type: "section",
    block_id: "digest_threshold",
    text: { type: "mrkdwn", text: "*Alert threshold*: organizers are warned before, and founders after, meetings above this." },
    accessory: { type: "static_select", action_id: "digest_threshold", initial_option: option(contents.threshold), options: choices.map(option) },
  });
  blocks.push(context([`<${appUrl}/meetings|Open Meet Receipt>`, note].filter(Boolean).join(" · ")));

  return { text: `Meet Receipt weekly: ${usd0.format(contents.total)} in meetings last week`, blocks };
}

type Errors = { email: string; message: string }[];

/**
 * Sends the digest if one is due and not yet sent for its period. More than one founder and a digest
 * channel set: one post to the channel. Otherwise each founder linked to Slack gets a DM.
 */
export async function sendDigest(now: Date): Promise<{ status: "sent" | "not_due" | "already_sent" | "no_recipients" | "failed"; errors: Errors }> {
  const settings = await getSettings();
  const period = dueDigestPeriod(now, settings);
  if (!period) return { status: "not_due", errors: [] };

  const useChannel = settings.founderAllowlist.length > 1 && settings.digestChannel !== null;
  const founders = useChannel
    ? []
    : (await db.select({ email: person.email, slackUserId: person.slackUserId }).from(person).where(inArray(person.email, settings.founderAllowlist))).filter(
        (entry): entry is { email: string; slackUserId: string } => entry.slackUserId !== null,
      );
  if (!useChannel && founders.length === 0) return { status: "no_recipients", errors: [] };

  const destination = useChannel ? `channel:${settings.digestChannel}` : `dm:${founders.map((entry) => entry.email).join(",")}`;
  const claimed = await db.insert(digestRun).values({ periodStart: period.start, periodEnd: period.end, sentAt: now, destination }).onConflictDoNothing().returning({ id: digestRun.id });
  if (claimed.length === 0) return { status: "already_sent", errors: [] };

  const note = !useChannel && settings.founderAllowlist.length > 1 ? "Set a private channel in Settings to share one digest between founders" : undefined;
  const message = composeDigest(await digestContents(period, now), process.env.APP_URL ?? "", note);
  const errors: Errors = [];
  if (useChannel) {
    try {
      await adapters().slack.postToChannel(settings.digestChannel!, message);
    } catch (error) {
      errors.push({ email: destination, message: error instanceof Error ? error.message : String(error) });
    }
  } else {
    for (const founder of founders) {
      try {
        await adapters().slack.sendDm(founder.slackUserId, message);
      } catch (error) {
        errors.push({ email: founder.email, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  const reached = useChannel ? (errors.length ? 0 : 1) : founders.length - errors.length;
  if (reached === 0) {
    // Nobody got it: release the period so the next run (within the day) tries again.
    await db.delete(digestRun).where(eq(digestRun.id, claimed[0].id));
    return { status: "failed", errors };
  }
  return { status: "sent", errors };
}
