export type Interval = [start: number, end: number];

/** Union of intervals: overlapping or touching stretches merge into one. */
export function union(intervals: Interval[]): Interval[] {
  const sorted = intervals.filter(([start, end]) => end > start).sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

export function totalMinutes(intervals: Interval[]): number {
  return Math.round(union(intervals).reduce((sum, [start, end]) => sum + (end - start), 0) / 60_000);
}

export const toIso = (intervals: Interval[]): [string, string][] => intervals.map(([start, end]) => [new Date(start).toISOString(), new Date(end).toISOString()]);
export const fromIso = (intervals: [string, string][]): Interval[] => intervals.map(([start, end]) => [Date.parse(start), Date.parse(end)]);
