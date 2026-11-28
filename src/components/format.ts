export const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

export const PLATFORM_LABEL: Record<string, string> = { meet: "Google Meet", zoom: "Zoom", other: "Other", none: "No link" };

export function dateTimeFormat(timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function perYearLabel(instancesPerYear: number | null): string {
  if (instancesPerYear === null) return "unknown";
  const rounded = Math.round(instancesPerYear * 10) / 10;
  return `${rounded}× / year`;
}
