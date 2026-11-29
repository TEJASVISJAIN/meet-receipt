import { CalendarAccessRevoked, type CalendarAuth } from "./types";
import type { Adapters, CreateBotInput, GoogleCalendarEvent, RecallParticipantEvent, RecallSpeakerSegment, RecallTranscriptBlock, SlackMessage, SlackUser } from "./types";
import { setAdapters } from "./index";
import type { ExtractionInput, ExtractionOutput } from "@/lib/extraction-schema";

/** In-memory stand-ins for every external service. Tests read and steer them through `fakes`. */
class FakeGoogleSignIn {
  nextEmail = "founder@example.test";
  nextEmailVerified = true;
  authorizationUrl(state: string) {
    const url = new URL("https://accounts.google.test/o/oauth2/auth");
    url.searchParams.set("state", state);
    return url;
  }
  async exchange() {
    return { email: this.nextEmail, emailVerified: this.nextEmailVerified };
  }
  /** What the next calendar consent returns; tests change these to simulate a refused or partial consent. */
  nextRefreshToken: string | null = "refresh-token-1";
  nextCalendarGranted = true;
  calendarAuthorizationUrl(state: string) {
    const url = new URL("https://accounts.google.test/o/oauth2/auth");
    url.searchParams.set("state", state);
    url.searchParams.set("scope", "openid email https://www.googleapis.com/auth/calendar.readonly");
    url.searchParams.set("access_type", "offline");
    return url;
  }
  async exchangeForCalendar() {
    return { email: this.nextEmail, emailVerified: this.nextEmailVerified, refreshToken: this.nextRefreshToken, calendarGranted: this.nextCalendarGranted };
  }
}

class FakeCalendar {
  eventsByUser = new Map<string, GoogleCalendarEvent[]>();
  calls: { userEmail: string; timeMin: string; timeMax: string; refreshToken?: string }[] = [];
  /** Refresh tokens Google no longer accepts. */
  revokedTokens = new Set<string>();
  /** Series master events by id, as `events.get` would return them. */
  masters = new Map<string, GoogleCalendarEvent>();
  getEventCalls: { userEmail: string; eventId: string }[] = [];

  /** Puts the event on each listed user's calendar, the way Google shows a shared invite. */
  addEvent(event: GoogleCalendarEvent, onCalendarsOf: string[]) {
    for (const email of onCalendarsOf) {
      const events = (this.eventsByUser.get(email) ?? []).filter((existing) => existing.id !== event.id);
      this.eventsByUser.set(email, [...events, event]);
    }
  }

  async getEvent(userEmail: string, eventId: string, auth?: CalendarAuth) {
    if (auth && this.revokedTokens.has(auth.refreshToken)) throw new CalendarAccessRevoked("revoked");
    this.getEventCalls.push({ userEmail, eventId });
    const master = this.masters.get(eventId);
    if (!master) throw new Error(`Calendar get ${eventId} failed: Not Found`);
    return master;
  }

  async listEvents(userEmail: string, range: { timeMin: string; timeMax: string }, auth?: CalendarAuth) {
    if (auth && this.revokedTokens.has(auth.refreshToken)) throw new CalendarAccessRevoked("Google no longer accepts this calendar connection; reconnect it on Home.");
    this.calls.push({ userEmail, ...range, ...(auth ? { refreshToken: auth.refreshToken } : {}) });
    const [from, to] = [Date.parse(range.timeMin), Date.parse(range.timeMax)];
    return (this.eventsByUser.get(userEmail) ?? []).filter((event) => {
      const start = Date.parse(event.start.dateTime ?? event.start.date ?? "");
      return start >= from && start < to;
    });
  }
}

class FakeRecall {
  createdBots: ({ id: string } & CreateBotInput)[] = [];
  deletedBots: string[] = [];

  async createBot(input: CreateBotInput) {
    const bot = { id: `bot_${this.createdBots.length + 1}`, ...input };
    this.createdBots.push(bot);
    return { id: bot.id };
  }

  async deleteBot(botId: string) {
    if (!this.createdBots.some((bot) => bot.id === botId)) throw new Error(`Recall delete ${botId} failed: 404`);
    this.deletedBots.push(botId);
  }

  participantEvents = new Map<string, RecallParticipantEvent[]>();
  participantEventCalls: string[] = [];

  async getParticipantEvents(botId: string) {
    this.participantEventCalls.push(botId);
    const events = this.participantEvents.get(botId);
    if (!events) throw new Error(`Recall participant events for ${botId} not ready`);
    return events;
  }

  transcripts = new Map<string, { transcript: RecallTranscriptBlock[]; speakerTimeline: RecallSpeakerSegment[] }>();
  transcriptCalls: string[] = [];
  mediaDeleted: string[] = [];
  failMediaDeletion = false;

  async getTranscript(botId: string) {
    this.transcriptCalls.push(botId);
    const files = this.transcripts.get(botId);
    if (!files) throw new Error(`Recall transcript for ${botId} not ready`);
    return files;
  }

  async deleteMedia(botId: string) {
    if (this.failMediaDeletion) throw new Error(`Recall delete media for ${botId} failed: 400 Cannot delete media for an in-progress bot.`);
    this.mediaDeleted.push(botId);
  }

  /** Bots created and not deleted. */
  get activeBots() {
    return this.createdBots.filter((bot) => !this.deletedBots.includes(bot.id));
  }

  /** Recall's own status history per bot, for the missed-webhook catch-up. */
  statusChanges = new Map<string, { code: string; subCode: string | null; at: string }[]>();
  async getStatusChanges(botId: string) {
    return this.statusChanges.get(botId) ?? [];
  }
}

class FakeSlack {
  users: SlackUser[] = [];
  sentDms: { slackUserId: string; message: SlackMessage }[] = [];

  addUser(id: string, email: string | null, extra: Partial<SlackUser> = {}) {
    this.users.push({ id, email, deleted: false, isBot: false, ...extra });
  }

  async listUsers() {
    return this.users;
  }

  threadReplies: { channel: string; threadTs: string; message: SlackMessage }[] = [];
  responses: { responseUrl: string; message: SlackMessage & { replace_original: boolean } }[] = [];

  async sendDm(slackUserId: string, message: SlackMessage) {
    this.sentDms.push({ slackUserId, message });
    return { channel: `D${slackUserId}`, ts: `${this.sentDms.length}.000100` };
  }

  async postInThread(channel: string, threadTs: string, message: SlackMessage) {
    this.threadReplies.push({ channel, threadTs, message });
  }

  channelPosts: { channel: string; message: SlackMessage }[] = [];

  async postToChannel(channel: string, message: SlackMessage) {
    this.channelPosts.push({ channel, message });
  }

  async respond(responseUrl: string, message: SlackMessage & { replace_original: boolean }) {
    this.responses.push({ responseUrl, message });
  }
}

class FakeLlm {
  /** Returned as the model's output; schema-valid unless a test replaces it. */
  nextExtraction: unknown = cannedExtraction();
  model = "claude-opus-5-5";
  failWith: Error | null = null;
  calls: ExtractionInput[] = [];
  async extract(input: ExtractionInput) {
    this.calls.push(input);
    if (this.failWith) throw this.failWith;
    return { output: this.nextExtraction, model: this.model };
  }
}

export function cannedExtraction(): ExtractionOutput {
  return {
    summary: "The team reviewed the planning board and agreed the order of next sprint's work.",
    decisions: [{ text: "Ship the billing export before the onboarding redesign." }],
    actionItems: [{ text: "Write the billing export spec.", owner: null, dueDate: null }],
    openQuestions: [{ text: "Who owns the onboarding redesign after the reorg?" }],
    topics: [
      { name: "Sprint priorities", sharePercent: 70 },
      { name: "Hiring", sharePercent: 30 },
    ],
  };
}

export let fakes = createFakes();

function createFakes() {
  return {
    googleSignIn: new FakeGoogleSignIn(),
    calendar: new FakeCalendar(),
    recall: new FakeRecall(),
    slack: new FakeSlack(),
    llm: new FakeLlm(),
  } satisfies Adapters;
}

export function installFakeAdapters() {
  fakes = createFakes();
  setAdapters(fakes);
}
