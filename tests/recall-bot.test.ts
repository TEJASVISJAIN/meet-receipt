import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import * as recallWebhookRoute from "@/app/api/recall/webhook/route";
import * as meetingDetail from "@/app/api/meetings/[id]/route";
import * as optOut from "@/app/api/meetings/[id]/opt-out/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import * as settings from "@/app/api/settings/route";
import { fakes } from "@/adapters/fakes";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { listMeetings } from "@/lib/meetings";
import { request, signIn } from "./http";
import { NOW, attendee, calendarEvent, meetLink, recurringSeries } from "./fixtures/calendar";
import { validSettings } from "./fixtures/settings";
import { RECALL_SECRET, recallWebhook } from "./recall-webhook";

let cookie: string;
const team = ["asha@acme.test", "ben@acme.test", "chen@acme.test", "dev@acme.test"];
const [ORGANIZER] = team;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  process.env.GOOGLE_WORKSPACE_DOMAIN = "acme.test";
  process.env.CRON_SECRET = "cron-secret";
  process.env.RECALL_WEBHOOK_SECRET = RECALL_SECRET;
  ({ cookie } = await signIn("founder@acme.test"));
  await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name: "Engineer", hourlyRate: "100" } }));
  for (const [index, email] of team.entries()) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name: email.split("@")[0] } }));
    fakes.slack.addUser(`U${index + 1}`, email);
  }
  await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));
  await settings.PUT(
    request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, alertThreshold: 100000, botName: "Acme Receipt (recording)", consentText: "Transcribing for a receipt. Anyone may remove me." } }),
  );
  await runCron(); // first sync: establishes the baseline
});

afterEach(() => {
  vi.useRealTimers();
});

async function runCron() {
  const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

/** Thursday Dec 3, 09:00 UTC, three or more internal people on Google Meet: bot-eligible. */
function standup(overrides: Partial<GoogleCalendarEvent> & { startsAt?: string } = {}) {
  return calendarEvent({ id: "standup", summary: "Team sync", startsAt: "2026-12-03T09:00:00Z", minutes: 30, organizer: { email: ORGANIZER }, attendees: team.slice(0, 3).map((email) => attendee(email)), ...meetLink("abc-defg-hij"), ...overrides });
}

async function meetingId(title: string) {
  const row = (await listMeetings({ includeUnpriced: true })).find((meeting) => meeting.title === title);
  return row!.id;
}

async function detail(id: number) {
  return (await meetingDetail.GET(request(`/api/meetings/${id}`, { cookie }), { params: Promise.resolve({ id: String(id) }) })).json();
}

async function setOptOut(id: number, scope: "meeting" | "series", value: "on" | "off") {
  const response = await optOut.POST(request(`/api/meetings/${id}/opt-out`, { method: "POST", cookie, form: { scope, value } }), { params: Promise.resolve({ id: String(id) }) });
  expect(response.status).toBe(303);
}

async function deliver(webhook: Request) {
  return recallWebhookRoute.POST(new NextRequest(webhook));
}

describe("scheduling bots", () => {
  it("creates exactly one bot for a newly bot-eligible meeting with the right settings", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    await runCron();

    const id = await meetingId("Team sync");
    expect(fakes.recall.createdBots).toEqual([
      {
        id: "bot_1",
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        joinAt: "2026-12-03T08:59:00.000Z",
        botName: "Acme Receipt (recording)",
        consentMessage: "Transcribing for a receipt. Anyone may remove me.",
        metadata: { meetingId: String(id) },
        recording: { transcript: true, participantEvents: true, video: false },
        retentionHours: 168,
      },
    ]);
    expect((await detail(id)).bot).toMatchObject({ status: "scheduled", joinAt: "2026-12-03T08:59:00.000Z" });
  });

  it("creates no bot for a 1:1, an external meeting, or a meeting starting within 10 minutes", async () => {
    fakes.calendar.addEvent(standup({ id: "oneonone", summary: "1:1", attendees: [attendee(team[0]), attendee(team[1])] }), [ORGANIZER]);
    fakes.calendar.addEvent(standup({ id: "ext", summary: "Customer", attendees: [...team.slice(0, 3).map((email) => attendee(email)), attendee("buyer@customer.test")] }), [ORGANIZER]);
    fakes.calendar.addEvent(standup({ id: "soon", summary: "Starting soon", startsAt: "2026-11-25T12:08:00Z" }), [ORGANIZER]);
    await runCron();
    expect(fakes.recall.createdBots).toEqual([]);
  });

  it("cancels the bot when the meeting stops being eligible", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    fakes.calendar.addEvent(standup({ attendees: [attendee(team[0]), attendee(team[1])] }), [ORGANIZER]);
    await runCron();
    expect(fakes.recall.deletedBots).toEqual(["bot_1"]);
    expect((await detail(await meetingId("Team sync"))).bot).toMatchObject({ status: "cancelled" });
  });

  it("cancels the bot when the meeting is cancelled", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    fakes.calendar.addEvent({ ...standup(), status: "cancelled" }, [ORGANIZER]);
    await runCron();
    expect(fakes.recall.activeBots).toEqual([]);
  });

  it("reschedules the bot when the meeting moves", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    fakes.calendar.addEvent(standup({ start: { dateTime: "2026-12-03T10:00:00Z" }, end: { dateTime: "2026-12-03T10:30:00Z" } }), [ORGANIZER]);
    await runCron();
    expect(fakes.recall.activeBots.map((bot) => bot.joinAt)).toEqual(["2026-12-03T09:59:00.000Z"]);
  });
});

describe("opting out", () => {
  it("cancels a meeting's bot when it is opted out, and schedules one again when opted back in", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    const id = await meetingId("Team sync");

    await setOptOut(id, "meeting", "on");
    expect(fakes.recall.activeBots).toEqual([]);
    await runCron();
    expect(fakes.recall.activeBots).toEqual([]);
    expect(await detail(id)).toMatchObject({ optedOut: true, botEligible: false });

    await setOptOut(id, "meeting", "off");
    expect(fakes.recall.activeBots).toHaveLength(1);
  });

  it("opting out a series cancels its bots and prevents bots for future instances", async () => {
    const weekly = recurringSeries({
      id: "planning",
      summary: "Weekly planning",
      rrule: "FREQ=WEEKLY;BYDAY=TU",
      dates: ["2026-12-01"],
      attendeesOn: () => team.slice(0, 3).map((email) => attendee(email)),
    });
    for (const instance of weekly.instances) fakes.calendar.addEvent({ ...instance, ...meetLink("pla-nnin-ggg") }, [ORGANIZER]);
    fakes.calendar.masters.set(weekly.master.id, weekly.master);
    await runCron();
    expect(fakes.recall.activeBots).toHaveLength(1);

    await setOptOut(await meetingId("Weekly planning"), "series", "on");
    expect(fakes.recall.activeBots).toHaveLength(0);

    const next = recurringSeries({ id: "planning", summary: "Weekly planning", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: ["2026-12-08"], attendeesOn: () => team.slice(0, 3).map((email) => attendee(email)) });
    fakes.calendar.addEvent({ ...next.instances[0], ...meetLink("pla-nnin-ggg") }, [ORGANIZER]);
    await runCron();
    expect(fakes.recall.activeBots).toHaveLength(0);
  });

  it("tells the founder when Recall refuses to cancel the bot", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    const id = await meetingId("Team sync");
    fakes.recall.deleteBot = async () => {
      throw new Error("Recall delete bot bot_1 failed: 405");
    };
    const response = await optOut.POST(request(`/api/meetings/${id}/opt-out`, { method: "POST", cookie, form: { scope: "meeting", value: "on" } }), { params: Promise.resolve({ id: String(id) }) });
    const error = new URL(response.headers.get("location")!).searchParams.get("error");
    expect(error).toContain("couldn't cancel");
    expect(error).toContain("405");
  });

  it("refuses opt-out changes without a founder session", async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    const id = await meetingId("Team sync");
    const response = await optOut.POST(request(`/api/meetings/${id}/opt-out`, { method: "POST", form: { scope: "meeting", value: "on" } }), { params: Promise.resolve({ id: String(id) }) });
    expect(response.status).toBe(401);
  });
});

describe("bot status webhooks", () => {
  let id: number;

  beforeEach(async () => {
    fakes.calendar.addEvent(standup(), [ORGANIZER]);
    await runCron();
    id = await meetingId("Team sync");
  });

  it("nudges the organizer exactly once when the bot is in the waiting room, even if the webhook repeats", async () => {
    const webhook = recallWebhook("bot.in_waiting_room", "bot_1", { id: "msg_wait" });
    expect((await deliver(webhook.clone())).status).toBe(200);
    expect((await deliver(webhook)).status).toBe(200);
    expect((await deliver(recallWebhook("bot.in_waiting_room", "bot_1"))).status).toBe(200);

    const nudges = fakes.slack.sentDms.filter((dm) => dm.message.text.includes("waiting room"));
    expect(nudges).toHaveLength(1);
    expect(nudges[0].slackUserId).toBe("U1");
    expect(nudges[0].message.text).toContain("Acme Receipt (recording)");
    expect((await detail(id)).bot.status).toBe("waiting_room");
  });

  it("records the minute the team removed the bot", async () => {
    await deliver(recallWebhook("bot.in_call_recording", "bot_1", { at: "2026-12-03T09:01:00Z" }));
    await deliver(recallWebhook("bot.call_ended", "bot_1", { subCode: "bot_kicked_from_call", at: "2026-12-03T09:24:30Z" }));
    expect(await detail(id)).toMatchObject({ botKickedAtMinute: 23, botNotAdmitted: false, bot: { status: "call_ended", endSubCode: "bot_kicked_from_call" } });
  });

  it.each(["timeout_exceeded_waiting_room", "call_ended_by_platform_waiting_room_timeout", "bot_kicked_from_waiting_room"])(
    "marks the meeting not admitted when the call ends with %s",
    async (subCode) => {
      await deliver(recallWebhook("bot.in_waiting_room", "bot_1"));
      await deliver(recallWebhook("bot.call_ended", "bot_1", { subCode }));
      expect(await detail(id)).toMatchObject({ botNotAdmitted: true, botKickedAtMinute: null });
    },
  );

  it("does not move a bot backwards when webhooks arrive out of order", async () => {
    await deliver(recallWebhook("bot.in_call_recording", "bot_1", { at: "2026-12-03T09:01:00Z" }));
    await deliver(recallWebhook("bot.joining_call", "bot_1", { at: "2026-12-03T08:59:30Z" }));
    expect((await detail(id)).bot.status).toBe("in_call");
    await deliver(recallWebhook("bot.done", "bot_1"));
    await deliver(recallWebhook("bot.in_call_recording", "bot_1"));
    expect((await detail(id)).bot.status).toBe("done");
  });

  it("accepts legacy svix-* headers", async () => {
    expect((await deliver(recallWebhook("bot.joining_call", "bot_1", { headerPrefix: "svix" }))).status).toBe(200);
    expect((await detail(id)).bot.status).toBe("joining");
  });

  it("rejects a webhook with a bad signature or a stale timestamp", async () => {
    const forged = recallWebhook("bot.in_waiting_room", "bot_1", { secret: `whsec_${Buffer.from("wrong-key").toString("base64")}` });
    expect((await deliver(forged)).status).toBe(401);
    const stale = recallWebhook("bot.in_waiting_room", "bot_1", { timestamp: Math.floor(Date.now() / 1000) - 600 });
    expect((await deliver(stale)).status).toBe(401);
    expect(fakes.slack.sentDms).toEqual([]);
  });

  it("acknowledges webhooks for unknown bots and unknown events without changing anything", async () => {
    expect((await deliver(recallWebhook("bot.in_waiting_room", "bot_from_another_env"))).status).toBe(200);
    expect((await deliver(recallWebhook("bot.breakout_room_entered", "bot_1"))).status).toBe(200);
    expect((await detail(id)).bot.status).toBe("scheduled");
  });
});

describe("consent message", () => {
  it("rejects a consent message longer than Google Meet's 500-character chat limit", async () => {
    const response = await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, consentText: "x".repeat(501) } }));
    expect(response.status).toBe(400);
  });
});
