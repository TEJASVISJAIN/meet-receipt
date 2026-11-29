import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, numeric, pgTable, serial, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/** Single-tenant: exactly one row, id = 1. */
export const orgSettings = pgTable("org_settings", {
  id: integer("id").primaryKey().default(1),
  loadedMultiplier: numeric("loaded_multiplier", { precision: 6, scale: 3, mode: "number" }).notNull().default(1),
  alertThreshold: numeric("alert_threshold", { precision: 12, scale: 2, mode: "number" }).notNull().default(1000),
  digestDay: text("digest_day").notNull().default("monday"),
  digestTime: text("digest_time").notNull().default("08:00"),
  timezone: text("timezone").notNull().default("UTC"),
  botName: text("bot_name").notNull().default("Meet Receipt (recording)"),
  consentText: text("consent_text").notNull(),
  founderAllowlist: text("founder_allowlist").array().notNull(),
  transcriptRetentionDays: integer("transcript_retention_days").notNull().default(30),
  /** Internal people a Meet call needs before a recording bot is booked. 2 is the floor: below that nothing is priced. */
  botMinInternal: integer("bot_min_internal").notNull().default(3),
  digestChannel: text("digest_channel"),
  /** Set when the first calendar sync finishes; pre-meeting alerts start after it so connecting doesn't DM about old invites. */
  calendarFirstSyncedAt: timestamp("calendar_first_synced_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A named hourly rate. Nobody's salary is stored, only the band they are priced at. */
export const rateBand = pgTable("rate_band", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  hourlyRate: numeric("hourly_rate", { precision: 10, scale: 2, mode: "number" }).notNull(),
});

export const person = pgTable("person", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  aliases: text("aliases").array().notNull().default([]),
  rateBandId: integer("rate_band_id").references(() => rateBand.id, { onDelete: "set null" }),
  active: boolean("active").notNull().default(true),
  /** Always true for Workspace-domain emails; true for contractors the founder marks internal. */
  isInternal: boolean("is_internal").notNull().default(true),
  slackUserId: text("slack_user_id"),
  /** The email on their Slack profile, when it isn't their work email. */
  slackEmail: text("slack_email"),
  /** Last successful calendar poll; null means the 90-day backfill has not run for this person. */
  calendarSyncedAt: timestamp("calendar_synced_at", { withTimezone: true }),
});

/**
 * One occurrence of a calendar event. Recurring instances share an iCalUID, so the key is
 * iCalUID plus the instance's original start time.
 */
export const meeting = pgTable(
  "meeting",
  {
    id: serial("id").primaryKey(),
    eventKey: text("event_key").notNull().unique(),
    iCalUID: text("ical_uid").notNull(),
    /** Google's recurringEventId; null for one-off meetings. */
    seriesId: text("series_id"),
    title: text("title").notNull(),
    organizerEmail: text("organizer_email"),
    scheduledStart: timestamp("scheduled_start", { withTimezone: true }).notNull(),
    scheduledEnd: timestamp("scheduled_end", { withTimezone: true }).notNull(),
    meetUrl: text("meet_url"),
    platform: text("platform", { enum: ["meet", "zoom", "other", "none"] }).notNull(),
    isPrivate: boolean("is_private").notNull().default(false),
    isExternal: boolean("is_external").notNull().default(false),
    isPriced: boolean("is_priced").notNull().default(false),
    /** The PRD's bot rules (3+ internal, no external, not private, Meet) before opt-outs. */
    botRulesMet: boolean("bot_rules_met").notNull().default(false),
    botEligible: boolean("bot_eligible").notNull().default(false),
    optedOut: boolean("opted_out").notNull().default(false),
    seriesOptedOut: boolean("series_opted_out").notNull().default(false),
    cancelled: boolean("cancelled").notNull().default(false),
    /** Minutes into the recording when someone removed the bot; null if it was not removed. */
    botKickedAtMinute: integer("bot_kicked_at_minute"),
    botNotAdmitted: boolean("bot_not_admitted").notNull().default(false),
    /** False until a bot measures real attendance; calendar-only costs are "scheduled, not observed". */
    observed: boolean("observed").notNull().default(false),
    costScheduled: numeric("cost_scheduled", { precision: 12, scale: 2, mode: "number" }).notNull().default(0),
    /** From observed attendance once a bot finishes; equals scheduled when the bot was kicked or not admitted. */
    costActual: numeric("cost_actual", { precision: 12, scale: 2, mode: "number" }),
    /** Someone in the call could not be matched to the roster, or was marked an outsider. */
    unrecognizedParticipant: boolean("unrecognized_participant").notNull().default(false),
    isEstimated: boolean("is_estimated").notNull().default(false),
    attendeeCount: integer("attendee_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("meeting_start_idx").on(table.scheduledStart), index("meeting_series_idx").on(table.seriesId)],
);

export const meetingAttendee = pgTable(
  "meeting_attendee",
  {
    id: serial("id").primaryKey(),
    meetingId: integer("meeting_id").notNull().references(() => meeting.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    personId: integer("person_id").references(() => person.id, { onDelete: "set null" }),
    rsvp: text("rsvp").notNull(),
    isInternal: boolean("is_internal").notNull(),
    scheduledMinutes: integer("scheduled_minutes").notNull().default(0),
    /** Hourly rate including the loaded multiplier, frozen when the row was priced. */
    rateSnapshot: numeric("rate_snapshot", { precision: 10, scale: 2, mode: "number" }).notNull().default(0),
    costScheduled: numeric("cost_scheduled", { precision: 12, scale: 2, mode: "number" }).notNull().default(0),
    actualMinutes: integer("actual_minutes"),
    costActual: numeric("cost_actual", { precision: 12, scale: 2, mode: "number" }),
    isEstimated: boolean("is_estimated").notNull().default(false),
  },
  (table) => [unique("meeting_attendee_unique").on(table.meetingId, table.email)],
);

/** A recurring calendar series, keyed by Google's recurringEventId. Cost aggregates are computed from its meetings on read. */
export const series = pgTable("series", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  /** RRULE/EXDATE lines from the series master event; null when it could not be read. */
  recurrence: text("recurrence").array(),
  ruleFetchedAt: timestamp("rule_fetched_at", { withTimezone: true }),
  ruleError: text("rule_error"),
  /** The calendar the series was last seen on, used to read its master event. */
  seenOnCalendarOf: text("seen_on_calendar_of").notNull(),
  /** Excluded from recording: no bot for any current or future instance. */
  optedOut: boolean("opted_out").notNull().default(false),
});

/** Every message the app sends about a meeting, so nobody is told the same thing twice. */
export const alert = pgTable(
  "alert",
  {
    id: serial("id").primaryKey(),
    meetingId: integer("meeting_id").references(() => meeting.id, { onDelete: "set null" }),
    /** Set for recurring meetings: alerts dedupe per series, not per occurrence. */
    seriesId: text("series_id"),
    type: text("type", { enum: ["pre_meeting_threshold", "bot_admit_nudge", "receipt_attendee", "receipt_organizer", "founder_cost_alert"] }).notNull(),
    recipientEmail: text("recipient_email").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    /** The meeting cost the alert reported, used to re-alert only when it grows. */
    cost: numeric("cost", { precision: 12, scale: 2, mode: "number" }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    /** Where a receipt DM landed, so the poll result can be posted in its thread. */
    slackChannel: text("slack_channel"),
    slackTs: text("slack_ts"),
    /** The receipt carried poll buttons: only these recipients may vote. */
    withPoll: boolean("with_poll").notNull().default(false),
  },
  (table) => [
    index("alert_lookup_idx").on(table.type, table.recipientEmail),
    // A receipt goes to each person once per meeting; inserting first claims it before sending.
    uniqueIndex("alert_receipt_once_idx")
      .on(table.meetingId, table.type, table.recipientEmail)
      .where(sql`${table.type} in ('receipt_attendee', 'receipt_organizer', 'founder_cost_alert')`),
  ],
);

export const BOT_STATUSES = ["scheduled", "joining", "waiting_room", "in_call", "call_ended", "done", "fatal", "cancelled"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

/** One Recall bot for one meeting. A rescheduled meeting gets a new row; the old one is cancelled. */
export const bot = pgTable(
  "bot",
  {
    id: serial("id").primaryKey(),
    meetingId: integer("meeting_id").notNull().references(() => meeting.id, { onDelete: "cascade" }),
    recallBotId: text("recall_bot_id").notNull().unique(),
    status: text("status", { enum: BOT_STATUSES }).notNull().default("scheduled"),
    meetingUrl: text("meeting_url").notNull(),
    joinAt: timestamp("join_at", { withTimezone: true }).notNull(),
    admittedAt: timestamp("admitted_at", { withTimezone: true }),
    callEndedAt: timestamp("call_ended_at", { withTimezone: true }),
    endSubCode: text("end_sub_code"),
    /** Attendance computed from the finished recording; null until then. */
    processedAt: timestamp("processed_at", { withTimezone: true }),
    transcriptFetchedAt: timestamp("transcript_fetched_at", { withTimezone: true }),
    /** Everything Recall stored for this bot was deleted; processing is complete. */
    mediaDeletedAt: timestamp("media_deleted_at", { withTimezone: true }),
    processingError: text("processing_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("bot_meeting_idx").on(table.meetingId)],
);

/** Recall webhook message ids already handled, so retries and duplicates are no-ops. */
export const recallWebhookEvent = pgTable("recall_webhook_event", {
  id: text("id").primaryKey(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
});

/**
 * One display name seen in a recorded call, with when it was present. Kept after Recall's copy is
 * deleted so a name can be matched later and the meeting re-priced.
 */
export const meetingParticipant = pgTable(
  "meeting_participant",
  {
    id: serial("id").primaryKey(),
    meetingId: integer("meeting_id").notNull().references(() => meeting.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    email: text("email"),
    /** Merged presence intervals as [startISO, endISO] pairs. */
    intervals: jsonb("intervals").$type<[string, string][]>().notNull(),
    personId: integer("person_id").references(() => person.id, { onDelete: "set null" }),
    matchStatus: text("match_status", { enum: ["matched", "unmatched", "external"] }).notNull(),
    matchMethod: text("match_method", { enum: ["email", "exact", "alias", "fuzzy", "manual"] }),
  },
  (table) => [index("meeting_participant_meeting_idx").on(table.meetingId), index("meeting_participant_status_idx").on(table.matchStatus)],
);

export interface TranscriptSegment {
  displayName: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface SpeakingInterval {
  displayName: string;
  startSeconds: number;
  endSeconds: number;
}

/**
 * A meeting's transcript, kept for the org's retention period. Purging clears the text but keeps the
 * row, so the meeting page can say the transcript expired; derived facts live elsewhere and stay.
 */
export const transcript = pgTable("transcript", {
  id: serial("id").primaryKey(),
  meetingId: integer("meeting_id").notNull().unique().references(() => meeting.id, { onDelete: "cascade" }),
  segments: jsonb("segments").$type<TranscriptSegment[]>(),
  speakerTimeline: jsonb("speaker_timeline").$type<SpeakingInterval[]>(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  purgedAt: timestamp("purged_at", { withTimezone: true }),
});

export interface StoredActionItem {
  text: string;
  /** The owner's name as the model gave it. */
  ownerName: string | null;
  /** The roster person it resolved to, when one matched. */
  ownerPersonId: number | null;
  /** YYYY-MM-DD, only when a due date was stated. */
  dueDate: string | null;
}

export interface StoredTopic {
  name: string;
  sharePercent: number;
}

/**
 * What a meeting produced, extracted from its transcript. Kept indefinitely: it outlives the transcript.
 * `running` claims the meeting so the webhook and the cron never pay for the same extraction twice.
 * A `failed` row stores nothing partial, only the error.
 */
export const extraction = pgTable("extraction", {
  id: serial("id").primaryKey(),
  meetingId: integer("meeting_id").notNull().unique().references(() => meeting.id, { onDelete: "cascade" }),
  status: text("status", { enum: ["running", "done", "failed"] }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  summary: text("summary"),
  decisions: jsonb("decisions").$type<string[]>(),
  actionItems: jsonb("action_items").$type<StoredActionItem[]>(),
  openQuestions: jsonb("open_questions").$type<string[]>(),
  topics: jsonb("topics").$type<StoredTopic[]>(),
  model: text("model"),
  extractedAt: timestamp("extracted_at", { withTimezone: true }),
  error: text("error"),
});

/**
 * Seconds spoken and share (percent, one decimal) per matched person in a meeting. One row with a
 * null person is the "unmatched" bucket. Derived from the speaker timeline and kept indefinitely.
 */
export const speakingShare = pgTable(
  "speaking_share",
  {
    id: serial("id").primaryKey(),
    meetingId: integer("meeting_id").notNull().references(() => meeting.id, { onDelete: "cascade" }),
    personId: integer("person_id").references(() => person.id, { onDelete: "set null" }),
    seconds: integer("seconds").notNull(),
    share: numeric("share", { precision: 4, scale: 1, mode: "number" }).notNull(),
  },
  (table) => [index("speaking_share_meeting_idx").on(table.meetingId)],
);

/** The "was this worth your time" poll for a meeting: opens with the first receipt, closes 24 hours later. */
export const poll = pgTable("poll", {
  id: serial("id").primaryKey(),
  meetingId: integer("meeting_id").notNull().unique().references(() => meeting.id, { onDelete: "cascade" }),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  closesAt: timestamp("closes_at", { withTimezone: true }).notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

export type PollValue = "worth" | "partly" | "not";

/** Who answered, never what. One per person per meeting. */
export const pollResponse = pgTable(
  "poll_response",
  {
    id: serial("id").primaryKey(),
    meetingId: integer("meeting_id").notNull().references(() => meeting.id, { onDelete: "cascade" }),
    personId: integer("person_id").notNull().references(() => person.id, { onDelete: "cascade" }),
    respondedAt: timestamp("responded_at", { withTimezone: true }).notNull(),
  },
  (table) => [unique("poll_response_once").on(table.meetingId, table.personId)],
);

/**
 * What was answered, never who. Deliberately no person column, no timestamp and no sequential id:
 * a random id and no time mean a vote can't be lined up with a response by order or by clock.
 */
export const pollVote = pgTable("poll_vote", {
  id: uuid("id").primaryKey().defaultRandom(),
  meetingId: integer("meeting_id").notNull().references(() => meeting.id, { onDelete: "cascade" }),
  value: text("value", { enum: ["worth", "partly", "not"] }).notNull(),
});

/** One row per digest period, inserted before sending so a period is never sent twice. */
export const digestRun = pgTable("digest_run", {
  id: serial("id").primaryKey(),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull().unique(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  /** "channel:C0123" or "dm:" plus the founder emails it reached. */
  destination: text("destination").notNull(),
});

/**
 * Raw Recall payloads kept for turning a real meeting into test fixtures (shakedown). Only written while
 * RECALL_CAPTURE=1; `pnpm capture:export` scrubs personal content before anything reaches the repo.
 */
export const recallCapture = pgTable(
  "recall_capture",
  {
    id: serial("id").primaryKey(),
    recallBotId: text("recall_bot_id").notNull(),
    kind: text("kind", { enum: ["webhook", "retrieve_bot", "participant_events", "transcript", "speaker_timeline"] }).notNull(),
    body: jsonb("body").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("recall_capture_bot_idx").on(table.recallBotId)],
);

/**
 * A Google Calendar a founder connected with their own consent (CALENDAR_ACCESS=connected), for setups
 * without a Workspace admin. The refresh token is encrypted with TOKEN_ENCRYPTION_KEY. `revokedAt` is set
 * when Google stops honoring it (revoked, or the 7-day limit on apps in Testing); reconnecting clears it.
 */
export const calendarConnection = pgTable("calendar_connection", {
  id: serial("id").primaryKey(),
  calendarEmail: text("calendar_email").notNull().unique(),
  connectedBy: text("connected_by").notNull(),
  refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  lastError: text("last_error"),
});
