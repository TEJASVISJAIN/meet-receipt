import { and, eq, notInArray } from "drizzle-orm";
import { adapters } from "@/adapters";
import { CalendarAccessRevoked, type GoogleCalendarEvent } from "@/adapters/types";
import { db } from "@/db/client";
import { meeting, meetingAttendee, orgSettings, person, rateBand, series } from "@/db/schema";
import { retryUnprocessedBots } from "./attendance";
import { calendarsToPoll, markCalendarRevoked, type CalendarTarget } from "./calendar-access";
import { extractPendingMeetings } from "./extraction";
import { sendReceipts } from "./receipts";
import { catchUpBotStatuses, reconcileBots } from "./bots";
import { classify, eventKey, type KnownPerson } from "./classify";
import { sendPreMeetingAlerts } from "./pre-meeting-alerts";
import { rateFor } from "./rates";
import { isWorkspaceEmail } from "./roster";
import { getSettings } from "./settings";

const DAY = 24 * 60 * 60 * 1000;
export const BACKFILL_DAYS = 90;
const REPOLL_PAST_DAYS = 2;
const LOOKAHEAD_DAYS = 14;

export interface SyncResult {
  calendarsPolled: number;
  backfilled: number;
  eventsSeen: number;
  meetingsUpserted: number;
  peopleDiscovered: number;
  seriesRulesRead: number;
  alertsSent: number;
  botsCreated: number;
  botsCancelled: number;
  meetingsExtracted: number;
  receiptsSent: number;
  errors: { email: string; message: string }[];
}

/**
 * Polls every calendar it can read (every Workspace colleague's with delegation, or the connected ones),
 * deduplicates the shared events,
 * and stores each occurrence with its classification and scheduled cost. Safe to re-run.
 */
export async function syncCalendars(now = new Date()): Promise<SyncResult> {
  const result: SyncResult = { calendarsPolled: 0, backfilled: 0, eventsSeen: 0, meetingsUpserted: 0, peopleDiscovered: 0, seriesRulesRead: 0, alertsSent: 0, botsCreated: 0, botsCancelled: 0, meetingsExtracted: 0, receiptsSent: 0, errors: [] };
  result.peopleDiscovered += await ensureFoundersOnRoster();
  const { calendarFirstSyncedAt } = await getSettings();

  const calendars = await calendarsToPoll();
  const events = new Map<string, GoogleCalendarEvent>();
  const seenOn = new Map<string, CalendarTarget>();

  for (const owner of calendars) {
    const firstSync = owner.calendarSyncedAt === null;
    const range = {
      timeMin: new Date(now.getTime() - (firstSync ? BACKFILL_DAYS : REPOLL_PAST_DAYS) * DAY).toISOString(),
      timeMax: new Date(now.getTime() + LOOKAHEAD_DAYS * DAY).toISOString(),
    };
    try {
      const listed = await adapters().calendar.listEvents(owner.email, range, owner.auth);
      for (const event of listed) {
        const key = eventKey(event);
        if (key && !events.has(key)) events.set(key, event);
        if (event.recurringEventId && !seenOn.has(event.recurringEventId)) seenOn.set(event.recurringEventId, owner);
      }
      await db.update(person).set({ calendarSyncedAt: now }).where(eq(person.id, owner.personId));
      result.calendarsPolled += 1;
      if (firstSync) result.backfilled += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof CalendarAccessRevoked) await markCalendarRevoked(owner.email, message, now);
      result.errors.push({ email: owner.email, message });
    }
  }

  result.eventsSeen = events.size;
  result.peopleDiscovered += await discoverWorkspacePeople([...events.values()]);

  const pricing = await loadPricing();
  const createdOrGrew: number[] = [];
  for (const [key, event] of events) {
    const change = await upsertMeeting(key, event, pricing, now);
    if (!change) continue;
    result.meetingsUpserted += 1;
    if (change.created || change.grew) createdOrGrew.push(change.meetingId);
  }
  result.seriesRulesRead = await refreshSeries(events, seenOn, now);

  if (calendarFirstSyncedAt) {
    const alerts = await sendPreMeetingAlerts(createdOrGrew, now);
    result.alertsSent = alerts.sent;
    result.errors.push(...alerts.errors);
  } else if (result.calendarsPolled > 0) {
    await db.update(orgSettings).set({ calendarFirstSyncedAt: now }).where(eq(orgSettings.id, 1));
  }

  const bots = await reconcileBots(now);
  result.botsCreated = bots.created;
  result.botsCancelled = bots.cancelled;
  result.errors.push(...bots.errors);

  const caughtUp = await catchUpBotStatuses(now);
  result.errors.push(...caughtUp.errors);

  const processing = await retryUnprocessedBots(now);
  result.errors.push(...processing.errors);

  const extracted = await extractPendingMeetings(now);
  result.meetingsExtracted = extracted.extracted;
  result.errors.push(...extracted.errors);

  const receipts = await sendReceipts(now);
  result.receiptsSent = receipts.sent;
  result.errors.push(...receipts.errors);
  return result;
}

const RULE_REFRESH_MS = DAY;

/** Records each recurring series seen and re-reads its recurrence rule from the master event at most daily. */
async function refreshSeries(events: Map<string, GoogleCalendarEvent>, seenOn: Map<string, CalendarTarget>, now: Date): Promise<number> {
  const latestTitle = new Map<string, string>();
  for (const event of events.values()) {
    if (event.recurringEventId && event.status !== "cancelled" && event.summary) latestTitle.set(event.recurringEventId, event.summary.trim());
  }
  let read = 0;
  for (const [seriesId, target] of seenOn) {
    const owner = target.email;
    const [existing] = await db.select().from(series).where(eq(series.id, seriesId));
    const title = latestTitle.get(seriesId) ?? existing?.title ?? "(no title)";
    const stale = !existing?.ruleFetchedAt || now.getTime() - existing.ruleFetchedAt.getTime() >= RULE_REFRESH_MS;
    let rule: { recurrence: string[] | null; ruleError: string | null; ruleFetchedAt: Date } | null = null;
    if (stale) {
      try {
        const master = await adapters().calendar.getEvent(owner, seriesId, target.auth);
        rule = { recurrence: master.recurrence ?? null, ruleError: null, ruleFetchedAt: now };
        read += 1;
      } catch (error) {
        rule = { recurrence: existing?.recurrence ?? null, ruleError: error instanceof Error ? error.message : String(error), ruleFetchedAt: now };
      }
    }
    await db
      .insert(series)
      .values({ id: seriesId, title, seenOnCalendarOf: owner, ...(rule ?? {}) })
      .onConflictDoUpdate({ target: series.id, set: { title, seenOnCalendarOf: owner, ...(rule ?? {}) } });
  }
  return read;
}

async function ensureFoundersOnRoster(): Promise<number> {
  const { founderAllowlist } = await getSettings();
  return addPeopleIfMissing(founderAllowlist.filter(isWorkspaceEmail).map((email) => ({ email, name: null })));
}

/** Everyone on the Workspace domain is internal automatically, so new colleagues join the roster unassigned. */
async function discoverWorkspacePeople(events: GoogleCalendarEvent[]): Promise<number> {
  const found = new Map<string, string | null>();
  for (const event of events) {
    for (const invitee of event.attendees ?? []) {
      const email = invitee.email?.toLowerCase();
      if (email && !invitee.resource && isWorkspaceEmail(email) && !found.has(email)) found.set(email, invitee.displayName ?? null);
    }
  }
  return addPeopleIfMissing([...found].map(([email, name]) => ({ email, name })));
}

async function addPeopleIfMissing(candidates: { email: string; name: string | null }[]): Promise<number> {
  if (candidates.length === 0) return 0;
  const inserted = await db
    .insert(person)
    .values(candidates.map(({ email, name }) => ({ email, name: name ?? nameFromEmail(email), isInternal: true })))
    .onConflictDoNothing({ target: person.email })
    .returning({ id: person.id });
  return inserted.length;
}

function nameFromEmail(email: string): string {
  return email
    .split("@")[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

interface Pricing {
  people: Map<string, KnownPerson & { bandRate: number | null }>;
  optedOutSeries: Set<string>;
  allBandRates: number[];
  loadedMultiplier: number;
  botMinInternal: number;
}

async function loadPricing(): Promise<Pricing> {
  const [{ loadedMultiplier, botMinInternal }, bands, rows, optedOut] = await Promise.all([
    getSettings(),
    db.select({ hourlyRate: rateBand.hourlyRate }).from(rateBand),
    db
      .select({ id: person.id, email: person.email, isInternal: person.isInternal, active: person.active, bandRate: rateBand.hourlyRate })
      .from(person)
      .leftJoin(rateBand, eq(person.rateBandId, rateBand.id)),
    db.select({ id: series.id }).from(series).where(eq(series.optedOut, true)),
  ]);
  return {
    people: new Map(rows.map((row) => [row.email, row])),
    optedOutSeries: new Set(optedOut.map((row) => row.id)),
    allBandRates: bands.map((band) => band.hourlyRate),
    loadedMultiplier,
    botMinInternal,
  };
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

interface MeetingChange {
  meetingId: number;
  created: boolean;
  /** More internal people are charged than before. */
  grew: boolean;
}

async function upsertMeeting(key: string, event: GoogleCalendarEvent, pricing: Pricing, now: Date): Promise<MeetingChange | null> {
  if (event.status === "cancelled") {
    await db.update(meeting).set({ cancelled: true, botEligible: false, updatedAt: now }).where(eq(meeting.eventKey, key));
    return null;
  }
  // All-day events are not meetings.
  if (!event.start?.dateTime || !event.end?.dateTime) return null;

  const start = new Date(event.start.dateTime);
  const end = new Date(event.end.dateTime);
  const minutes = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000));
  const classification = classify(event, (email) => pricing.people.get(email), isWorkspaceEmail, pricing.botMinInternal);

  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(meeting).where(eq(meeting.eventKey, key));
    const existingRates = existing
      ? new Map(
          (await tx.select().from(meetingAttendee).where(eq(meetingAttendee.meetingId, existing.id))).map((row) => [
            row.email,
            { rate: row.rateSnapshot, estimated: row.isEstimated },
          ]),
        )
      : new Map<string, { rate: number; estimated: boolean }>();
    // Rates freeze once a meeting has ended; until then they follow the current bands.
    const frozen = existing !== undefined && end <= now;

    const lines = classification.attendees.map((row) => {
      const known = pricing.people.get(row.email);
      const current = row.isInternal ? rateFor(known?.bandRate ?? null, pricing.allBandRates, pricing.loadedMultiplier) : { hourlyRate: 0, estimated: false };
      const snapshot = frozen && existingRates.has(row.email) ? existingRates.get(row.email)! : { rate: current.hourlyRate, estimated: current.estimated };
      const scheduledMinutes = row.charged ? minutes : 0;
      return {
        email: row.email,
        personId: row.personId ?? known?.id ?? null,
        rsvp: row.rsvp,
        isInternal: row.isInternal,
        scheduledMinutes,
        rateSnapshot: snapshot.rate,
        isEstimated: row.isInternal && snapshot.estimated,
        costScheduled: roundCents((scheduledMinutes / 60) * snapshot.rate),
      };
    });
    const charged = lines.filter((line) => line.scheduledMinutes > 0);

    const values = {
      eventKey: key,
      iCalUID: event.iCalUID,
      seriesId: event.recurringEventId ?? null,
      title: event.summary?.trim() || "(no title)",
      organizerEmail: event.organizer?.email?.toLowerCase() ?? null,
      scheduledStart: start,
      scheduledEnd: end,
      meetUrl: classification.meetUrl,
      platform: classification.platform,
      isPrivate: classification.isPrivate,
      isExternal: classification.isExternal,
      isPriced: classification.isPriced,
      botRulesMet: classification.botEligibleByRules,
      seriesOptedOut: event.recurringEventId ? pricing.optedOutSeries.has(event.recurringEventId) : false,
      botEligible:
        classification.botEligibleByRules && !existing?.optedOut && !(event.recurringEventId && pricing.optedOutSeries.has(event.recurringEventId)),
      cancelled: false,
      costScheduled: classification.isPriced ? roundCents(charged.reduce((sum, line) => sum + line.costScheduled, 0)) : 0,
      isEstimated: classification.isPriced && charged.some((line) => line.isEstimated),
      attendeeCount: charged.length,
      updatedAt: now,
    };

    const [stored] = existing
      ? await tx.update(meeting).set(values).where(eq(meeting.id, existing.id)).returning({ id: meeting.id })
      : await tx.insert(meeting).values(values).returning({ id: meeting.id });

    const emails = lines.map((line) => line.email);
    await tx
      .delete(meetingAttendee)
      .where(emails.length ? and(eq(meetingAttendee.meetingId, stored.id), notInArray(meetingAttendee.email, emails)) : eq(meetingAttendee.meetingId, stored.id));
    for (const line of lines) {
      await tx
        .insert(meetingAttendee)
        .values({ meetingId: stored.id, ...line })
        .onConflictDoUpdate({ target: [meetingAttendee.meetingId, meetingAttendee.email], set: line });
    }
    return { meetingId: stored.id, created: !existing, grew: existing !== undefined && charged.length > existing.attendeeCount };
  });
}

