import type { ExtractionInput } from "@/lib/extraction-schema";
/**
 * The edges of the system. Everything outside the app (Google, Recall, Slack, Anthropic)
 * is reached only through these interfaces, so the whole pipeline can run against fakes.
 * Method sets grow slice by slice; each one is added when a slice first needs it.
 */

export interface GoogleSignInAdapter {
  authorizationUrl(state: string, codeVerifier: string): URL;
  /** Exchanges an OAuth code for the signed-in user's verified email. */
  exchange(code: string, codeVerifier: string): Promise<{ email: string; emailVerified: boolean }>;
  /** Consent for read-only calendar access with offline access (a refresh token), for connected calendars. */
  calendarAuthorizationUrl(state: string, codeVerifier: string): URL;
  exchangeForCalendar(
    code: string,
    codeVerifier: string,
  ): Promise<{ email: string; emailVerified: boolean; refreshToken: string | null; calendarGranted: boolean }>;
}

/** How to reach one calendar: delegation impersonates the user; a refresh token is the user's own consent. */
export type CalendarAuth = { refreshToken: string } | undefined;

/** Google no longer honors a connected calendar's refresh token: the founder has to reconnect. */
export class CalendarAccessRevoked extends Error {}

/**
 * The subset of a Google Calendar API v3 Event resource the app reads, kept in Google's own
 * shape so captured API responses can be replayed as fixtures unchanged.
 * https://developers.google.com/calendar/api/v3/reference/events
 */
export interface GoogleCalendarEvent {
  id: string;
  iCalUID: string;
  status?: "confirmed" | "tentative" | "cancelled";
  summary?: string;
  description?: string;
  location?: string;
  visibility?: "default" | "public" | "private" | "confidential";
  start: { dateTime?: string; date?: string; timeZone?: string };
  end: { dateTime?: string; date?: string; timeZone?: string };
  recurringEventId?: string;
  originalStartTime?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: {
    email?: string;
    displayName?: string;
    responseStatus?: "needsAction" | "declined" | "tentative" | "accepted";
    organizer?: boolean;
    resource?: boolean;
    self?: boolean;
  }[];
  /** RRULE/EXDATE lines; present only on a recurring series' master event. */
  recurrence?: string[];
  hangoutLink?: string;
  conferenceData?: {
    conferenceSolution?: { key?: { type?: string } };
    entryPoints?: { entryPointType?: string; uri?: string }[];
  };
}

export interface CalendarAdapter {
  /** Expanded instances (singleEvents=true), including cancelled ones, for one user's primary calendar. */
  listEvents(userEmail: string, range: { timeMin: string; timeMax: string }, auth?: CalendarAuth): Promise<GoogleCalendarEvent[]>;
  /** One event by id from the user's primary calendar, used to read a series master's recurrence rule. */
  getEvent(userEmail: string, eventId: string, auth?: CalendarAuth): Promise<GoogleCalendarEvent>;
}

/** What the app asks Recall for. The adapter translates this policy into Recall's request shape. */
export interface CreateBotInput {
  meetingUrl: string;
  joinAt: string;
  botName: string;
  /** Posted to everyone in the meeting chat when the bot joins. */
  consentMessage: string;
  /** Echoed back on every webhook. */
  metadata: Record<string, string>;
  recording: { transcript: true; participantEvents: true; video: false };
  retentionHours: number;
}

/** Recall's participant object, as in its download schemas (docs.recall.ai/docs/download-schemas). */
export interface RecallParticipant {
  id: number;
  name: string | null;
  is_host?: boolean | null;
  platform?: string | null;
  email?: string | null;
}

/** One entry of a recording's participant events file, in Recall's own shape so captured files replay unchanged. */
export interface RecallParticipantEvent {
  id: string;
  action: string;
  participant: RecallParticipant;
  timestamp: { absolute: string; relative: number };
}

/** One block of Recall's transcript file: a participant and their words (docs.recall.ai/docs/download-schemas). */
export interface RecallTranscriptBlock {
  participant: RecallParticipant;
  language_code?: string;
  words: { text: string; start_timestamp: { absolute: string | null; relative: number }; end_timestamp: { absolute: string | null; relative: number } }[];
}

/** One entry of Recall's speaker timeline file: a participant speaking from start to end. */
export interface RecallSpeakerSegment {
  participant: RecallParticipant;
  start_timestamp: { absolute: string | null; relative: number };
  end_timestamp: { absolute: string | null; relative: number };
}

export interface RecallAdapter {
  createBot(input: CreateBotInput): Promise<{ id: string }>;
  /** Cancels a scheduled bot that has not joined yet. */
  deleteBot(botId: string): Promise<void>;
  /** The participant events file of a finished bot's recording. */
  getParticipantEvents(botId: string): Promise<RecallParticipantEvent[]>;
  /** The transcript and speaker timeline files of a finished bot's recording. */
  getTranscript(botId: string): Promise<{ transcript: RecallTranscriptBlock[]; speakerTimeline: RecallSpeakerSegment[] }>;
  /** Permanently deletes everything Recall stored for the bot. */
  deleteMedia(botId: string): Promise<void>;
  /** The bot's status history from Retrieve Bot, oldest first: for catching up on webhooks that never arrived. */
  getStatusChanges(botId: string): Promise<{ code: string; subCode: string | null; at: string }[]>;
}

export interface SlackMessage {
  text: string;
  blocks?: unknown[];
}

export interface SlackUser {
  id: string;
  email: string | null;
  deleted: boolean;
  isBot: boolean;
}

export interface SlackAdapter {
  /** Every member of the workspace (users.list); emails need the users:read.email scope. */
  listUsers(): Promise<SlackUser[]>;
  /** Sends a DM; returns where it landed so a thread reply can follow. */
  sendDm(slackUserId: string, message: SlackMessage): Promise<{ channel: string; ts: string }>;
  postInThread(channel: string, threadTs: string, message: SlackMessage): Promise<void>;
  /** Posts to a channel the app has been invited to. */
  postToChannel(channel: string, message: SlackMessage): Promise<void>;
  /** Answers a button click through its response_url, replacing the clicked message. */
  respond(responseUrl: string, message: SlackMessage & { replace_original: boolean }): Promise<void>;
}

export interface LlmAdapter {
  /**
   * Runs one transcript through the model with structured outputs. `output` is whatever came back;
   * the caller validates it. `model` is the model that actually answered (a fallback may have).
   */
  extract(input: ExtractionInput): Promise<{ output: unknown; model: string }>;
}

export interface Adapters {
  googleSignIn: GoogleSignInAdapter;
  calendar: CalendarAdapter;
  recall: RecallAdapter;
  slack: SlackAdapter;
  llm: LlmAdapter;
}
