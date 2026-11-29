import type { GoogleCalendarEvent } from "@/adapters/types";

export type Platform = "meet" | "zoom" | "other" | "none";

export interface KnownPerson {
  id: number;
  isInternal: boolean;
  active: boolean;
}

export interface ClassifiedAttendee {
  email: string;
  displayName: string | null;
  rsvp: string;
  personId: number | null;
  isInternal: boolean;
  /** Internal, active, and not declined: counts toward pricing and bot thresholds. */
  counts: boolean;
  /** Only accepted invitees are charged scheduled time. */
  charged: boolean;
}

export interface Classification {
  attendees: ClassifiedAttendee[];
  platform: Platform;
  meetUrl: string | null;
  isPrivate: boolean;
  isExternal: boolean;
  isPriced: boolean;
  /** Before opt-outs, which live on the stored meeting. */
  botEligibleByRules: boolean;
}

const ZOOM = /https?:\/\/[\w.-]*zoom\.us\/\S+/i;

export function detectPlatform(event: GoogleCalendarEvent): { platform: Platform; meetUrl: string | null } {
  const conferenceType = event.conferenceData?.conferenceSolution?.key?.type;
  const videoUri = event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri;
  if (event.hangoutLink || conferenceType === "hangoutsMeet") {
    return { platform: "meet", meetUrl: event.hangoutLink ?? videoUri ?? null };
  }
  const haystack = [videoUri, event.location, event.description].filter(Boolean).join(" ");
  if (ZOOM.test(haystack)) return { platform: "zoom", meetUrl: null };
  if (event.conferenceData || event.location?.trim()) return { platform: "other", meetUrl: null };
  return { platform: "none", meetUrl: null };
}

/**
 * The PRD's meeting rules in one place:
 * priced = 2+ internal attendees; external = any non-internal attendee, whatever their RSVP;
 * bot-eligible = priced, at least `botMinInternal` internal (3 unless Settings says otherwise), no external,
 * not private, on Google Meet.
 */
export function classify(
  event: GoogleCalendarEvent,
  lookup: (email: string) => KnownPerson | undefined,
  isWorkspaceEmail: (email: string) => boolean,
  botMinInternal = 3,
): Classification {
  const invitees = event.attendees?.length
    ? event.attendees
    : event.organizer?.email
      ? [{ email: event.organizer.email, displayName: event.organizer.displayName, responseStatus: "accepted" as const }]
      : [];

  const attendees: ClassifiedAttendee[] = invitees
    .filter((invitee) => invitee.email && !("resource" in invitee && invitee.resource))
    .map((invitee) => {
      const email = invitee.email!.toLowerCase();
      const known = lookup(email);
      const isInternal = known?.isInternal === true || isWorkspaceEmail(email);
      const rsvp = invitee.responseStatus ?? "needsAction";
      const active = known?.active ?? true;
      return {
        email,
        displayName: invitee.displayName ?? null,
        rsvp,
        personId: known?.id ?? null,
        isInternal,
        counts: isInternal && active && rsvp !== "declined",
        charged: isInternal && active && rsvp === "accepted",
      };
    });

  const internalCount = attendees.filter((row) => row.counts).length;
  const isExternal = attendees.some((row) => !row.isInternal);
  const isPrivate = event.visibility === "private" || event.visibility === "confidential";
  const { platform, meetUrl } = detectPlatform(event);
  const isPriced = internalCount >= 2;

  return {
    attendees,
    platform,
    meetUrl,
    isPrivate,
    isExternal,
    isPriced,
    botEligibleByRules: isPriced && internalCount >= botMinInternal && !isExternal && !isPrivate && platform === "meet",
  };
}

/**
 * Stable identity for one occurrence. A one-off event is its iCalUID, so moving it updates the same
 * meeting. Recurring instances share an iCalUID, so they add the instance's original start time,
 * which Google keeps fixed even when that one instance is rescheduled.
 */
export function eventKey(event: GoogleCalendarEvent): string | null {
  if (!event.iCalUID) return null;
  const originalStart = event.originalStartTime?.dateTime ?? event.originalStartTime?.date;
  return originalStart ? `${event.iCalUID}|${new Date(originalStart).toISOString()}` : event.iCalUID;
}
