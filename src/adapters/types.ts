/**
 * The edges of the system. Everything outside the app (Google, Recall, Slack, Anthropic)
 * is reached only through these interfaces, so the whole pipeline can run against fakes.
 * Method sets grow slice by slice; each one is added when a slice first needs it.
 */

export interface GoogleSignInAdapter {
  authorizationUrl(state: string, codeVerifier: string): URL;
  /** Exchanges an OAuth code for the signed-in user's verified email. */
  exchange(code: string, codeVerifier: string): Promise<{ email: string; emailVerified: boolean }>;
}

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
  listEvents(userEmail: string, range: { timeMin: string; timeMax: string }): Promise<GoogleCalendarEvent[]>;
  /** One event by id from the user's primary calendar, used to read a series master's recurrence rule. */
  getEvent(userEmail: string, eventId: string): Promise<GoogleCalendarEvent>;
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

export interface RecallAdapter {
  createBot(input: CreateBotInput): Promise<{ id: string }>;
  /** Cancels a scheduled bot that has not joined yet. */
  deleteBot(botId: string): Promise<void>;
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
  sendDm(slackUserId: string, message: SlackMessage): Promise<void>;
}

export interface LlmAdapter {
  extract(transcript: string): Promise<unknown>;
}

export interface Adapters {
  googleSignIn: GoogleSignInAdapter;
  calendar: CalendarAdapter;
  recall: RecallAdapter;
  slack: SlackAdapter;
  llm: LlmAdapter;
}
