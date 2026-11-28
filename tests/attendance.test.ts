import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as recallWebhookRoute from "@/app/api/recall/webhook/route";
import * as meetingDetail from "@/app/api/meetings/[id]/route";
import * as participantRoute from "@/app/api/participants/[id]/route";
import * as todos from "@/app/api/todos/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import { fakes } from "@/adapters/fakes";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { listMeetings } from "@/lib/meetings";
import { request, signIn } from "./http";
import { NOW, attendee, calendarEvent, meetLink } from "./fixtures/calendar";
import { RECALL_SECRET, participantEvents, recallWebhook } from "./recall-webhook";

let cookie: string;

const ROSTER = [
  ["asha@acme.test", "Asha Rao", "Engineer"],
  ["ben@acme.test", "Ben Okafor", "Engineer"],
  ["chen@acme.test", "Chen Li", "Lead"],
  ["rohan@acme.test", "Rohan Iyer", "Engineer"],
] as const;
const [ASHA, BEN, CHEN, ROHAN] = ROSTER.map(([email]) => email);

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  process.env.GOOGLE_WORKSPACE_DOMAIN = "acme.test";
  process.env.CRON_SECRET = "cron-secret";
  process.env.RECALL_WEBHOOK_SECRET = RECALL_SECRET;
  ({ cookie } = await signIn("founder@acme.test"));
  for (const [name, hourlyRate] of [["Engineer", "120"], ["Lead", "240"]]) {
    await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name, hourlyRate } }));
  }
  const bands = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  const bandId = (name: string) => String(bands.find((band: { name: string }) => band.name === name).id);
  for (const [email, name, band] of ROSTER) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name, rateBandId: bandId(band) } }));
  }
  await runCron(); // first sync baseline
});

afterEach(() => {
  vi.useRealTimers();
});

async function runCron() {
  const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

async function deliver(webhook: Request) {
  const response = await recallWebhookRoute.POST(new NextRequest(webhook));
  expect(response.status).toBe(200);
}

/** 30-minute meeting on Friday Nov 27, 09:00–09:30 UTC: Engineers $120/hr, Chen $240/hr. Scheduled cost $300 with all four. */
function review(id: string, overrides: Partial<GoogleCalendarEvent> = {}) {
  return calendarEvent({
    id,
    summary: `Review ${id}`,
    startsAt: "2026-11-27T09:00:00Z",
    minutes: 30,
    organizer: { email: ASHA },
    attendees: [ASHA, BEN, CHEN, ROHAN].map((email) => attendee(email)),
    ...meetLink(`rev-${id}`),
    ...overrides,
  });
}

/** Schedules a bot for the meeting, then plays it: admitted at 09:00, call ended at `endedAt`, done. */
async function holdMeeting(id: string, stretches: Parameters<typeof participantEvents>[0], options: { endedAt?: string; subCode?: string; event?: Partial<GoogleCalendarEvent> } = {}) {
  fakes.calendar.addEvent(review(id, options.event), [ASHA]);
  await runCron();
  const meeting = (await listMeetings({ includeUnpriced: true })).find((row) => row.title === `Review ${id}`)!;
  const recallBotId = fakes.recall.activeBots.find((bot) => bot.metadata.meetingId === String(meeting.id))!.id;

  vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
  fakes.recall.participantEvents.set(recallBotId, participantEvents(stretches, "2026-11-27T09:00:00Z"));
  await deliver(recallWebhook("bot.in_call_recording", recallBotId, { at: "2026-11-27T09:00:00Z" }));
  await deliver(recallWebhook("bot.call_ended", recallBotId, { subCode: options.subCode ?? "call_ended_by_host", at: options.endedAt ?? "2026-11-27T09:30:00Z" }));
  await deliver(recallWebhook("bot.done", recallBotId, { at: options.endedAt ?? "2026-11-27T09:30:00Z" }));
  vi.setSystemTime(NOW);
  return { meetingId: meeting.id, recallBotId };
}

async function detail(id: number) {
  vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
  const response = await meetingDetail.GET(request(`/api/meetings/${id}`, { cookie }), { params: Promise.resolve({ id: String(id) }) });
  const body = await response.json();
  if (response.status !== 200) throw new Error(`detail ${id}: ${response.status} ${JSON.stringify(body)}`);
  vi.setSystemTime(NOW);
  return body;
}

function line(meeting: { attendees: { email: string }[] }, email: string) {
  return meeting.attendees.find((row) => row.email === email) as unknown as { scheduledMinutes: number; actualMinutes: number | null; costScheduled: number; costActual: number | null };
}

const everyoneOnTime: Parameters<typeof participantEvents>[0] = [
  ["Asha Rao", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"],
  ["Ben Okafor", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"],
  ["Chen Li", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"],
  ["Rohan Iyer", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"],
];

describe("attendance from participant events", () => {
  it("merges a rejoin and a second device into one stretch with the right minutes", async () => {
    const { meetingId } = await holdMeeting("rejoin", [
      ...everyoneOnTime.slice(1),
      ["Asha Rao", "2026-11-27T09:00:00Z", "2026-11-27T09:10:00Z"],
      ["Asha Rao", "2026-11-27T09:12:00Z", "2026-11-27T09:30:00Z", { newId: true }],
      ["Asha Rao", "2026-11-27T09:20:00Z", "2026-11-27T09:25:00Z", { newId: true }],
    ]);
    expect(line(await detail(meetingId), ASHA)).toMatchObject({ scheduledMinutes: 30, actualMinutes: 28, costActual: 56 });
  });

  it("counts an early join and a 10-minute overrun", async () => {
    const { meetingId } = await holdMeeting(
      "overrun",
      [["Asha Rao", "2026-11-27T08:58:00Z", "2026-11-27T09:40:00Z"], ...everyoneOnTime.slice(1).map(([name]) => [name, "2026-11-27T09:00:00Z", "2026-11-27T09:40:00Z"] as [string, string, string])],
      { endedAt: "2026-11-27T09:40:00Z" },
    );
    const meeting = await detail(meetingId);
    expect(line(meeting, ASHA)).toMatchObject({ actualMinutes: 42, costActual: 84 });
    expect(line(meeting, CHEN)).toMatchObject({ actualMinutes: 40, costActual: 160 });
    expect(meeting).toMatchObject({ observed: true, costScheduled: 300, costActual: 404 });
  });

  it("closes a stretch with no leave event at the end of the call", async () => {
    const { meetingId } = await holdMeeting("noleave", [...everyoneOnTime.slice(1), ["Asha Rao", "2026-11-27T09:05:00Z", null]], { endedAt: "2026-11-27T09:30:00Z" });
    expect(line(await detail(meetingId), ASHA)).toMatchObject({ actualMinutes: 25 });
  });

  it("charges less than scheduled when people leave early, and nothing for an invitee who never came", async () => {
    const { meetingId } = await holdMeeting("early", [
      ["Asha Rao", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"],
      ["Ben Okafor", "2026-11-27T09:00:00Z", "2026-11-27T09:15:00Z"],
      ["Chen Li", "2026-11-27T09:00:00Z", "2026-11-27T09:20:00Z"],
    ]);
    const meeting = await detail(meetingId);
    expect(line(meeting, BEN)).toMatchObject({ actualMinutes: 15, costActual: 30 });
    expect(line(meeting, ROHAN)).toMatchObject({ actualMinutes: 0, costActual: 0 });
    expect(meeting.costActual).toBe(60 + 30 + 80);
    expect(meeting.costActual).toBeLessThan(meeting.costScheduled);
  });

  it("charges an invitee who declined but showed up anyway", async () => {
    const { meetingId } = await holdMeeting("declined", everyoneOnTime, {
      event: { attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN), attendee(ROHAN, "declined")] },
    });
    expect(line(await detail(meetingId), ROHAN)).toMatchObject({ scheduledMinutes: 0, actualMinutes: 30, costActual: 60 });
  });

  it("ignores the bot itself", async () => {
    const { meetingId } = await holdMeeting("withbot", [...everyoneOnTime, ["Meet Receipt (recording)", "2026-11-27T08:59:00Z", "2026-11-27T09:30:00Z"]]);
    const meeting = await detail(meetingId);
    expect(meeting.unrecognizedParticipant).toBe(false);
    expect(meeting.participants.map((row: { displayName: string }) => row.displayName)).not.toContain("Meet Receipt (recording)");
  });

  it("processes a finished bot once even if done is delivered twice", async () => {
    const { recallBotId } = await holdMeeting("twice", everyoneOnTime);
    await deliver(recallWebhook("bot.done", recallBotId));
    expect(fakes.recall.participantEventCalls).toEqual([recallBotId]);
  });

  it("retries on the next cron run when the participant events are not ready", async () => {
    fakes.calendar.addEvent(review("late"), [ASHA]);
    await runCron();
    const [bot] = fakes.recall.activeBots;
    vi.setSystemTime(new Date("2026-11-27T10:00:00Z"));
    await deliver(recallWebhook("bot.in_call_recording", bot.id, { at: "2026-11-27T09:00:00Z" }));
    await deliver(recallWebhook("bot.done", bot.id, { at: "2026-11-27T09:30:00Z" }));
    expect((await detail(Number(bot.metadata.meetingId))).observed).toBe(false);

    fakes.recall.participantEvents.set(bot.id, participantEvents(everyoneOnTime, "2026-11-27T09:00:00Z"));
    vi.setSystemTime(new Date("2026-11-27T10:15:00Z"));
    await runCron();
    expect((await detail(Number(bot.metadata.meetingId))).observed).toBe(true);
  });
});

describe("kicked or not admitted", () => {
  it.each([["kicked", "bot_kicked_from_call"], ["not admitted", "timeout_exceeded_waiting_room"]])(
    "keeps the scheduled cost as actual and stays 'scheduled, not observed' when the bot was %s",
    async (_label, subCode) => {
      const { meetingId } = await holdMeeting(subCode.slice(0, 8), everyoneOnTime.slice(0, 2), { subCode, endedAt: "2026-11-27T09:12:00Z" });
      const meeting = await detail(meetingId);
      expect(meeting).toMatchObject({ observed: false, costActual: 300, costScheduled: 300 });
      expect(line(meeting, CHEN)).toMatchObject({ actualMinutes: 30, costActual: 120 });
    },
  );
});

describe("matching display names to people", () => {
  it.each<[string, string, string | undefined]>([
    ["lower-case exact name", "chen li", undefined],
    ["reversed name order", "Li Chen", undefined],
    ["first name only when unique", "Chen", undefined],
    ["email from Recall", "C. L. (laptop)", "chen@acme.test"],
  ])("matches by %s", async (_label, name, email) => {
    const { meetingId } = await holdMeeting("m", [...everyoneOnTime.filter(([n]) => n !== "Chen Li"), [name, "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z", { email }]]);
    const meeting = await detail(meetingId);
    expect(line(meeting, CHEN)).toMatchObject({ actualMinutes: 30 });
    expect(meeting.unrecognizedParticipant).toBe(false);
  });

  it("leaves 'Rohan's iPhone' unmatched as a to-do, then matches it automatically after it is resolved", async () => {
    const stretches: Parameters<typeof participantEvents>[0] = [...everyoneOnTime.slice(0, 3), ["Rohan's iPhone", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"]];
    const first = await holdMeeting("first", stretches);
    let meeting = await detail(first.meetingId);
    expect(meeting.unrecognizedParticipant).toBe(true);
    expect(line(meeting, ROHAN)).toMatchObject({ actualMinutes: 0 });

    const list = await (await todos.GET(request("/api/todos", { cookie }))).json();
    expect(list.unmatchedNames).toEqual([expect.objectContaining({ displayName: "Rohan's iPhone", meetingId: first.meetingId, meetingTitle: "Review first" })]);

    const rohan = (await (await people.GET(request("/api/people", { cookie }))).json()).find((row: { email: string }) => row.email === ROHAN);
    const resolve = await participantRoute.POST(
      request(`/api/participants/${list.unmatchedNames[0].id}`, { method: "POST", cookie, form: { personId: String(rohan.id) } }),
      { params: Promise.resolve({ id: String(list.unmatchedNames[0].id) }) },
    );
    expect(resolve.status).toBe(303);

    meeting = await detail(first.meetingId);
    expect(meeting.unrecognizedParticipant).toBe(false);
    expect(line(meeting, ROHAN)).toMatchObject({ actualMinutes: 30, costActual: 60 });
    expect((await (await todos.GET(request("/api/todos", { cookie }))).json()).unmatchedNames).toEqual([]);

    const second = await holdMeeting("second", stretches);
    meeting = await detail(second.meetingId);
    expect(meeting.unrecognizedParticipant).toBe(false);
    expect(line(meeting, ROHAN)).toMatchObject({ actualMinutes: 30 });
  });

  it("keeps the unrecognized flag when a name is resolved as an outsider", async () => {
    const { meetingId } = await holdMeeting("outsider", [...everyoneOnTime, ["Dana from Vendor", "2026-11-27T09:00:00Z", "2026-11-27T09:30:00Z"]]);
    const [todo] = (await (await todos.GET(request("/api/todos", { cookie }))).json()).unmatchedNames;
    await participantRoute.POST(request(`/api/participants/${todo.id}`, { method: "POST", cookie, form: { personId: "external" } }), { params: Promise.resolve({ id: String(todo.id) }) });

    const meeting = await detail(meetingId);
    expect(meeting.unrecognizedParticipant).toBe(true);
    expect(meeting.participants.find((row: { displayName: string }) => row.displayName === "Dana from Vendor")).toMatchObject({ matchStatus: "external" });
    expect((await (await todos.GET(request("/api/todos", { cookie }))).json()).unmatchedNames).toEqual([]);
  });

  it("refuses to resolve names without a founder session", async () => {
    const response = await participantRoute.POST(request("/api/participants/1", { method: "POST", form: { personId: "external" } }), { params: Promise.resolve({ id: "1" }) });
    expect(response.status).toBe(401);
  });
});
