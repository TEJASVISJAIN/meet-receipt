import { expect, vi } from "vitest";
import { NextRequest } from "next/server";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as recallWebhookRoute from "@/app/api/recall/webhook/route";
import * as meetingDetail from "@/app/api/meetings/[id]/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import { fakes } from "@/adapters/fakes";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { settleBackgroundWork } from "@/lib/background";
import { listMeetings } from "@/lib/meetings";
import { request, signIn } from "./http";
import { NOW, attendee, calendarEvent, meetLink } from "./fixtures/calendar";
import { RECALL_SECRET, participantEvents, recallWebhook, transcriptFiles } from "./recall-webhook";

/**
 * Shared setup for slices that start from a finished recording: four roster people, a meeting on
 * Friday Nov 27 09:00–09:30 UTC with a scheduled bot, and a helper that plays the call through
 * Recall's webhooks with participant events and a transcript.
 */
export const ROSTER = [
  ["asha@acme.test", "Asha Rao", "Engineer"],
  ["ben@acme.test", "Ben Okafor", "Engineer"],
  ["chen@acme.test", "Chen Li", "Lead"],
  ["rohan@acme.test", "Rohan Iyer", "Engineer"],
] as const;
export const [ASHA, BEN, CHEN, ROHAN] = ROSTER.map(([email]) => email);
export const MEETING_START = "2026-11-27T09:00:00Z";
export const AFTER_MEETING = new Date("2026-11-27T10:00:00Z");

export async function setUpRecordedMeetings(): Promise<{ cookie: string }> {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  process.env.GOOGLE_WORKSPACE_DOMAIN = "acme.test";
  process.env.CRON_SECRET = "cron-secret";
  process.env.RECALL_WEBHOOK_SECRET = RECALL_SECRET;
  const { cookie } = await signIn("founder@acme.test");
  for (const [name, hourlyRate] of [["Engineer", "120"], ["Lead", "240"]]) {
    await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name, hourlyRate } }));
  }
  const bands = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  const bandId = (name: string) => String(bands.find((band: { name: string }) => band.name === name).id);
  for (const [email, name, band] of ROSTER) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name, rateBandId: bandId(band) } }));
  }
  await runCron();
  return { cookie };
}

export async function runCron(at?: Date) {
  if (at) vi.setSystemTime(at);
  const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

/** Delivers a webhook and waits for the work it scheduled after its response (extraction). */
export async function deliver(webhook: Request) {
  const response = await recallWebhookRoute.POST(new NextRequest(webhook));
  expect(response.status).toBe(200);
  await settleBackgroundWork();
}

export const everyoneOnTime: Parameters<typeof participantEvents>[0] = ROSTER.map(([, name]) => [name, MEETING_START, "2026-11-27T09:30:00Z"]);

export interface HoldOptions {
  stretches?: Parameters<typeof participantEvents>[0];
  transcript?: Parameters<typeof transcriptFiles>[0] | null;
  subCode?: string;
  endedAt?: string;
  event?: Partial<GoogleCalendarEvent>;
}

/** Books the meeting on the calendar and lets the cron schedule its bot. Returns the meeting and Recall bot ids. */
export async function bookMeeting(id: string, options: Pick<HoldOptions, "event"> = {}) {
  fakes.calendar.addEvent(
    calendarEvent({
      id,
      summary: `Review ${id}`,
      startsAt: MEETING_START,
      minutes: 30,
      organizer: { email: ASHA },
      attendees: [ASHA, BEN, CHEN, ROHAN].map((email) => attendee(email)),
      ...meetLink(`rev-${id}`),
      ...options.event,
    }),
    [ASHA],
  );
  vi.setSystemTime(NOW);
  await runCron();
  const meeting = (await listMeetings({ includeUnpriced: true })).find((row) => row.title === `Review ${id}`)!;
  const recallBotId = fakes.recall.activeBots.find((bot) => bot.metadata.meetingId === String(meeting.id))!.id;
  return { meetingId: meeting.id, recallBotId };
}

/** Books the meeting, then plays its bot: admitted at 09:00, call ended, done. Leaves the clock just after the meeting. */
export async function holdMeeting(id: string, options: HoldOptions = {}) {
  const { meetingId, recallBotId } = await bookMeeting(id, options);

  vi.setSystemTime(AFTER_MEETING);
  fakes.recall.participantEvents.set(recallBotId, participantEvents(options.stretches ?? everyoneOnTime, MEETING_START));
  if (options.transcript !== null) {
    fakes.recall.transcripts.set(recallBotId, transcriptFiles(options.transcript ?? [["Asha Rao", 5, 20, "Let's ship the pricing page on Friday"]], MEETING_START));
  }
  const endedAt = options.endedAt ?? "2026-11-27T09:30:00Z";
  await deliver(recallWebhook("bot.in_call_recording", recallBotId, { at: MEETING_START }));
  await deliver(recallWebhook("bot.call_ended", recallBotId, { subCode: options.subCode ?? "call_ended_by_host", at: endedAt }));
  await deliver(recallWebhook("bot.done", recallBotId, { at: endedAt }));
  return { meetingId, recallBotId };
}

export async function meetingDetailFor(cookie: string, id: number) {
  const response = await meetingDetail.GET(request(`/api/meetings/${id}`, { cookie }), { params: Promise.resolve({ id: String(id) }) });
  const body = await response.json();
  if (response.status !== 200) throw new Error(`detail ${id}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}
