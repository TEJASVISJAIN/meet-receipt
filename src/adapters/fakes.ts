import type { Adapters, CalendarEvent, SlackMessage } from "./types";
import { setAdapters } from "./index";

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
}

class FakeCalendar {
  eventsByUser = new Map<string, CalendarEvent[]>();
  async listEvents(userEmail: string) {
    return this.eventsByUser.get(userEmail) ?? [];
  }
}

class FakeRecall {
  createdBots: { id: string; meetingUrl: string; joinAt: string; botName: string }[] = [];
  async createBot(input: { meetingUrl: string; joinAt: string; botName: string }) {
    const bot = { id: `bot_${this.createdBots.length + 1}`, ...input };
    this.createdBots.push(bot);
    return { id: bot.id };
  }
}

class FakeSlack {
  sentDms: { slackUserId: string; message: SlackMessage }[] = [];
  async sendDm(slackUserId: string, message: SlackMessage) {
    this.sentDms.push({ slackUserId, message });
  }
}

class FakeLlm {
  nextExtraction: unknown = {};
  async extract() {
    return this.nextExtraction;
  }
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
