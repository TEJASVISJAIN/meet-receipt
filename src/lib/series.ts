import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, series } from "@/db/schema";
import { frequencyFromRecurrence, frequencyFromSpacing } from "./recurrence";

const DAY = 86_400_000;
const AVERAGE_WINDOW_DAYS = 90;
const TREND_WINDOW_DAYS = 30;
/** Changes smaller than this read as flat. */
const TREND_THRESHOLD = 0.05;

type MeetingRow = typeof meeting.$inferSelect;

export interface SeriesTrend {
  direction: "up" | "down" | "flat" | "new";
  /** Fractional change in average cost per instance, last 30 days vs the 30 before; null when either window is empty. */
  costChange: number | null;
  attendeesBefore: number | null;
  attendeesNow: number | null;
}

export interface SeriesSummary {
  id: string;
  title: string;
  instancesPerYear: number | null;
  frequencySource: "rule" | "observed" | null;
  heldInstances: number;
  averageCost: number;
  annualRunRate: number;
  ended: boolean;
  trend: SeriesTrend;
  /** Cost of each held instance in the last 90 days, oldest first, for the sparkline. */
  costHistory: { start: string; cost: number }[];
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

function summarize(row: typeof series.$inferSelect, instances: MeetingRow[], now: Date): SeriesSummary {
  const held = instances.filter((instance) => instance.isPriced && instance.scheduledStart <= now);
  const inWindow = (days: number, offsetDays = 0) => (instance: MeetingRow) => {
    const age = now.getTime() - instance.scheduledStart.getTime();
    return age >= offsetDays * DAY && age < (offsetDays + days) * DAY;
  };

  const recent = held.filter(inWindow(AVERAGE_WINDOW_DAYS));
  const basis = recent.length ? recent : instances.filter((instance) => instance.isPriced);
  const averageCost = round(mean(basis.map((instance) => (instance.costActual ?? instance.costScheduled))) ?? 0, 2);

  const fromRule = frequencyFromRecurrence(row.recurrence);
  const observed = fromRule ? null : frequencyFromSpacing(instances.map((instance) => instance.scheduledStart));
  const instancesPerYear = fromRule?.instancesPerYear ?? observed;
  const ended = fromRule?.until != null && fromRule.until < now;

  const last = held.filter(inWindow(TREND_WINDOW_DAYS));
  const before = held.filter(inWindow(TREND_WINDOW_DAYS, TREND_WINDOW_DAYS));
  const [costNow, costBefore] = [mean(last.map((i) => (i.costActual ?? i.costScheduled))), mean(before.map((i) => (i.costActual ?? i.costScheduled)))];
  const costChange = costNow !== null && costBefore ? round(costNow / costBefore - 1, 3) : null;
  const attendeesNow = mean(last.map((i) => i.attendeeCount));
  const attendeesBefore = mean(before.map((i) => i.attendeeCount));

  return {
    id: row.id,
    title: row.title,
    instancesPerYear,
    frequencySource: fromRule ? "rule" : observed !== null ? "observed" : null,
    heldInstances: recent.length,
    averageCost,
    annualRunRate: ended || instancesPerYear === null ? 0 : round(averageCost * instancesPerYear, 2),
    ended,
    trend: {
      direction: costChange === null ? "new" : costChange > TREND_THRESHOLD ? "up" : costChange < -TREND_THRESHOLD ? "down" : "flat",
      costChange,
      attendeesBefore: attendeesBefore === null ? null : round(attendeesBefore, 1),
      attendeesNow: attendeesNow === null ? null : round(attendeesNow, 1),
    },
    costHistory: recent
      .sort((a, b) => a.scheduledStart.getTime() - b.scheduledStart.getTime())
      .map((instance) => ({ start: instance.scheduledStart.toISOString(), cost: (instance.costActual ?? instance.costScheduled) })),
  };
}

async function instancesBySeries(seriesId?: string) {
  const rows = await db
    .select()
    .from(meeting)
    .where(and(isNotNull(meeting.seriesId), eq(meeting.cancelled, false), seriesId ? eq(meeting.seriesId, seriesId) : undefined))
    .orderBy(desc(meeting.scheduledStart));
  const grouped = new Map<string, MeetingRow[]>();
  for (const row of rows) grouped.set(row.seriesId!, [...(grouped.get(row.seriesId!) ?? []), row]);
  return grouped;
}

/** Recurring series with at least one priced instance, highest annual run rate first. */
export async function listSeries(now = new Date()): Promise<SeriesSummary[]> {
  const [rows, grouped] = await Promise.all([db.select().from(series), instancesBySeries()]);
  return rows
    .filter((row) => grouped.get(row.id)?.some((instance) => instance.isPriced))
    .map((row) => summarize(row, grouped.get(row.id)!, now))
    .sort((a, b) => b.annualRunRate - a.annualRunRate || b.averageCost - a.averageCost);
}

export async function getSeries(id: string, now = new Date()) {
  const [row] = await db.select().from(series).where(eq(series.id, id));
  if (!row) return null;
  const instances = (await instancesBySeries(id)).get(id) ?? [];
  return {
    ...summarize(row, instances, now),
    recurrence: row.recurrence,
    instances: instances.map((instance) => ({
      id: instance.id,
      scheduledStart: instance.scheduledStart.toISOString(),
      costScheduled: (instance.costActual ?? instance.costScheduled),
      attendeeCount: instance.attendeeCount,
      priced: instance.isPriced,
      observed: instance.observed,
      estimated: instance.isEstimated,
      upcoming: instance.scheduledStart > now,
    })),
  };
}
