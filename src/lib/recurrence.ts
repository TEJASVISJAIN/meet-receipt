export interface Frequency {
  instancesPerYear: number;
  /** End of the series from UNTIL, if any. */
  until: Date | null;
}

/**
 * Instances per year implied by an RFC 5545 RRULE, e.g. weekly on weekdays = 260.
 * Returns null when no RRULE line is present or FREQ is unsupported.
 */
export function frequencyFromRecurrence(lines: string[] | null | undefined): Frequency | null {
  const rule = lines?.find((line) => line.startsWith("RRULE:"));
  if (!rule) return null;
  const parts = Object.fromEntries(
    rule
      .slice("RRULE:".length)
      .split(";")
      .map((part) => part.split("=") as [string, string]),
  );
  const interval = Math.max(1, Number(parts.INTERVAL ?? 1) || 1);
  const byDay = parts.BYDAY ? parts.BYDAY.split(",").length : 0;
  const byMonthDay = parts.BYMONTHDAY ? parts.BYMONTHDAY.split(",").length : 0;

  let perPeriod: number;
  switch (parts.FREQ) {
    case "DAILY":
      perPeriod = byDay ? byDay * 52 : 365;
      break;
    case "WEEKLY":
      perPeriod = Math.max(1, byDay) * 52;
      break;
    case "MONTHLY":
      perPeriod = Math.max(1, byDay || byMonthDay) * 12;
      break;
    case "YEARLY":
      perPeriod = 1;
      break;
    default:
      return null;
  }
  return { instancesPerYear: round2(perPeriod / interval), until: parseUntil(parts.UNTIL) };
}

/**
 * Instances per year estimated from observed starts, for when the rule can't be read: the count
 * over the period they cover (first to last plus one typical gap, rounded up to whole weeks so
 * weekday-only series count their weekends). Null with fewer than two instances.
 */
export function frequencyFromSpacing(starts: Date[]): number | null {
  if (starts.length < 2) return null;
  const DAY = 86_400_000;
  const sorted = [...starts].map((date) => date.getTime()).sort((a, b) => a - b);
  const gaps = sorted.slice(1).map((time, index) => time - sorted[index]).sort((a, b) => a - b);
  const medianGapDays = gaps[Math.floor(gaps.length / 2)] / DAY;
  const coveredDays = (sorted.at(-1)! - sorted[0]) / DAY + medianGapDays;
  if (coveredDays <= 0) return null;
  const periodDays = coveredDays >= 7 ? Math.ceil(coveredDays / 7 - 1e-9) * 7 : coveredDays;
  return Math.round((starts.length * 365) / periodDays);
}

function parseUntil(value: string | undefined): Date | null {
  const match = value?.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/);
  if (!match) return null;
  const [, year, month, day, hour = "23", minute = "59", second = "59"] = match;
  return new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second));
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
