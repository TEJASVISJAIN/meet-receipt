import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as purgeCron from "@/app/api/cron/purge-transcripts/route";
import * as participantRoute from "@/app/api/participants/[id]/route";
import * as people from "@/app/api/people/route";
import * as settings from "@/app/api/settings/route";
import { fakes } from "@/adapters/fakes";
import { request } from "./http";
import { validSettings } from "./fixtures/settings";
import { transcriptFiles } from "./recall-webhook";
import { AFTER_MEETING, MEETING_START, ROHAN, everyoneOnTime, holdMeeting, meetingDetailFor, runCron, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;

beforeEach(async () => {
  ({ cookie } = await setUpRecordedMeetings());
});

afterEach(() => {
  vi.useRealTimers();
});

const DAY = 86_400_000;

async function purge(at: Date) {
  vi.setSystemTime(at);
  const response = await purgeCron.GET(request("/api/cron/purge-transcripts", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

const conversation: Parameters<typeof transcriptFiles>[0] = [
  ["Asha Rao", 5, 20, "Let's ship the pricing page on Friday"],
  ["Rohan's iPhone", 21, 30, "I can own the copy changes"],
  ["Chen Li", 31, 40, "Agreed, Friday it is"],
];

describe("fetching the transcript", () => {
  it("stores the transcript with an expiry, then deletes the recording at Recall", async () => {
    const { meetingId, recallBotId } = await holdMeeting("ok", { transcript: conversation });
    const detail = await meetingDetailFor(cookie, meetingId);

    expect(detail.transcript).toMatchObject({ status: "available", expiresAt: new Date(AFTER_MEETING.getTime() + 30 * DAY).toISOString() });
    expect(detail.transcript.segments).toEqual([
      { speaker: "Asha Rao", startSeconds: 5, endSeconds: 20, text: "Let's ship the pricing page on Friday" },
      { speaker: "Rohan's iPhone", startSeconds: 21, endSeconds: 30, text: "I can own the copy changes" },
      { speaker: "Chen Li", startSeconds: 31, endSeconds: 40, text: "Agreed, Friday it is" },
    ]);
    expect(fakes.recall.mediaDeleted).toEqual([recallBotId]);
  });

  it("uses the retention period from settings", async () => {
    await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, transcriptRetentionDays: 7 } }));
    const { meetingId } = await holdMeeting("short", { transcript: conversation });
    expect((await meetingDetailFor(cookie, meetingId)).transcript.expiresAt).toBe(new Date(AFTER_MEETING.getTime() + 7 * DAY).toISOString());
  });

  it("labels a speaker with the roster name once their display name is matched", async () => {
    const { meetingId } = await holdMeeting("names", { transcript: conversation, stretches: [...everyoneOnTime.slice(0, 3), ["Rohan's iPhone", MEETING_START, "2026-11-27T09:30:00Z"]] });
    const unmatched = (await meetingDetailFor(cookie, meetingId)).participants.find((row: { displayName: string }) => row.displayName === "Rohan's iPhone");
    const rohan = (await (await people.GET(request("/api/people", { cookie }))).json()).find((row: { email: string }) => row.email === ROHAN);
    await participantRoute.POST(request(`/api/participants/${unmatched.id}`, { method: "POST", cookie, form: { personId: String(rohan.id) } }), {
      params: Promise.resolve({ id: String(unmatched.id) }),
    });
    expect((await meetingDetailFor(cookie, meetingId)).transcript.segments[1].speaker).toBe("Rohan Iyer");
  });

  it("does not delete at Recall when the transcript fetch fails, and retries on the next run", async () => {
    const { meetingId, recallBotId } = await holdMeeting("retry", { transcript: null });
    expect(fakes.recall.mediaDeleted).toEqual([]);
    expect((await meetingDetailFor(cookie, meetingId)).transcript).toMatchObject({ status: "pending" });
    expect((await meetingDetailFor(cookie, meetingId)).observed).toBe(true);

    fakes.recall.transcripts.set(recallBotId, transcriptFiles(conversation, MEETING_START));
    await runCron(new Date(AFTER_MEETING.getTime() + 15 * 60_000));
    expect((await meetingDetailFor(cookie, meetingId)).transcript.status).toBe("available");
    expect(fakes.recall.mediaDeleted).toEqual([recallBotId]);
    expect(fakes.recall.participantEventCalls).toEqual([recallBotId]);
  });

  it("retries a failed deletion without fetching the transcript again", async () => {
    fakes.recall.failMediaDeletion = true;
    const { recallBotId } = await holdMeeting("delfail", { transcript: conversation });
    expect(fakes.recall.mediaDeleted).toEqual([]);

    fakes.recall.failMediaDeletion = false;
    await runCron(new Date(AFTER_MEETING.getTime() + 15 * 60_000));
    expect(fakes.recall.mediaDeleted).toEqual([recallBotId]);
    expect(fakes.recall.transcriptCalls).toEqual([recallBotId]);
  });

  it("stops retrying once Recall's own 7-day retention has passed", async () => {
    const { recallBotId } = await holdMeeting("giveup", { transcript: null });
    await runCron(new Date(AFTER_MEETING.getTime() + 9 * DAY));
    const calls = fakes.recall.transcriptCalls.length;
    await runCron(new Date(AFTER_MEETING.getTime() + 9 * DAY + 15 * 60_000));
    expect(fakes.recall.transcriptCalls.length).toBe(calls);
    expect(fakes.recall.transcriptCalls.filter((id) => id === recallBotId).length).toBeGreaterThan(0);
  });

  it("skips the transcript for a meeting where the team removed the bot, but still deletes the recording", async () => {
    const { meetingId, recallBotId } = await holdMeeting("kicked", { transcript: conversation, subCode: "bot_kicked_from_call", endedAt: "2026-11-27T09:12:00Z" });
    expect(fakes.recall.transcriptCalls).toEqual([]);
    expect(fakes.recall.mediaDeleted).toEqual([recallBotId]);
    expect((await meetingDetailFor(cookie, meetingId)).transcript).toMatchObject({ status: "none" });
  });

  it("never asks Recall for video", async () => {
    await holdMeeting("novideo", { transcript: conversation });
    expect(fakes.recall.createdBots.every((bot) => bot.recording.video === false)).toBe(true);
  });
});

describe("purging transcripts", () => {
  it("removes transcript text after it expires and keeps costs and attendance", async () => {
    const { meetingId } = await holdMeeting("purge", { transcript: conversation });
    const before = await meetingDetailFor(cookie, meetingId);

    const early = await purge(new Date(AFTER_MEETING.getTime() + 29 * DAY));
    expect(early.purged).toBe(0);
    const result = await purge(new Date(AFTER_MEETING.getTime() + 30 * DAY + 60_000));
    expect(result.purged).toBe(1);

    vi.setSystemTime(new Date(AFTER_MEETING.getTime() + 30 * DAY + 120_000));
    const { cookie: fresh } = await (await import("./http")).signIn("founder@acme.test");
    const after = await meetingDetailFor(fresh, meetingId);
    expect(after.transcript).toEqual({ status: "expired", expiresAt: before.transcript.expiresAt, segments: [] });
    expect(after.costActual).toBe(before.costActual);
    expect(after.attendees).toEqual(before.attendees);
    expect(after.participants).toEqual(before.participants);
  });

  it("refuses the purge route without the cron secret", async () => {
    expect((await purgeCron.GET(request("/api/cron/purge-transcripts", { bearer: "nope" }))).status).toBe(401);
  });
});
