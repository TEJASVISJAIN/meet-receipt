import type { GoogleCalendarEvent } from "@/adapters/types";

/** Fixed clock for calendar tests: Wednesday 2026-11-25 12:00 UTC. */
export const NOW = new Date("2026-11-25T12:00:00Z");

type Attendee = NonNullable<GoogleCalendarEvent["attendees"]>[number];

export function attendee(email: string, responseStatus: Attendee["responseStatus"] = "accepted", extra: Partial<Attendee> = {}): Attendee {
  return { email, responseStatus, ...extra };
}

let counter = 0;

/** A Google Calendar event resource with sensible defaults: 60 minutes, organizer accepted, no conferencing. */
export function calendarEvent(overrides: Partial<GoogleCalendarEvent> & { startsAt?: string; minutes?: number } = {}): GoogleCalendarEvent {
  counter += 1;
  const { startsAt = "2026-11-24T10:00:00Z", minutes = 60, ...rest } = overrides;
  const start = new Date(startsAt);
  const end = new Date(start.getTime() + minutes * 60_000);
  const id = rest.id ?? `evt${counter}`;
  return {
    id,
    iCalUID: `${id}@google.com`,
    status: "confirmed",
    summary: `Meeting ${counter}`,
    start: { dateTime: start.toISOString() },
    end: { dateTime: end.toISOString() },
    organizer: { email: rest.attendees?.[0]?.email },
    ...rest,
  };
}

export const meetLink = (code = "abc-defg-hij") => ({
  hangoutLink: `https://meet.google.com/${code}`,
  conferenceData: {
    conferenceSolution: { key: { type: "hangoutsMeet" } },
    entryPoints: [{ entryPointType: "video", uri: `https://meet.google.com/${code}` }],
  },
});
