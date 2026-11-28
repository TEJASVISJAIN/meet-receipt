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

export interface CalendarEvent {
  iCalUID: string;
  summary: string;
  start: string;
  end: string;
}

export interface CalendarAdapter {
  listEvents(userEmail: string, range: { timeMin: string; timeMax: string }): Promise<CalendarEvent[]>;
}

export interface RecallAdapter {
  createBot(input: { meetingUrl: string; joinAt: string; botName: string }): Promise<{ id: string }>;
}

export interface SlackMessage {
  text: string;
  blocks?: unknown[];
}

export interface SlackAdapter {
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
