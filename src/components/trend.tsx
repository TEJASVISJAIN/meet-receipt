import type { SeriesTrend } from "@/lib/series";

export function Trend({ trend }: { trend: SeriesTrend }) {
  if (trend.direction === "new") return <span className="muted small" title="Not enough history for a month-over-month comparison">new</span>;
  const percent = `${trend.costChange! > 0 ? "+" : ""}${Math.round(trend.costChange! * 100)}%`;
  const arrow = trend.direction === "up" ? "▲" : trend.direction === "down" ? "▼" : "▬";
  const people =
    trend.attendeesBefore !== null && trend.attendeesNow !== null && trend.attendeesBefore !== trend.attendeesNow
      ? ` · ${trend.attendeesBefore} → ${trend.attendeesNow} people`
      : "";
  return (
    <span className={`trend ${trend.direction}`} title="Average cost per meeting, last 30 days vs the 30 days before">
      {arrow} {percent}
      <span className="muted">{people}</span>
    </span>
  );
}
