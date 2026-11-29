import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakes } from "@/adapters/fakes";
import { recallWebhook } from "./recall-webhook";
import { bookMeeting, deliver, meetingDetailFor, runCron, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;

beforeEach(async () => {
  ({ cookie } = await setUpRecordedMeetings());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("catching up on webhooks that never arrived", () => {
  it("asks Recall for the history of a bot that should be finished, and processes it", async () => {
    const { meetingId, recallBotId } = await bookMeeting("missed");
    vi.setSystemTime(new Date("2026-11-27T09:01:00Z"));
    // Only "recording" arrived; "removed from the call" and "done" were never delivered.
    await deliver(recallWebhook("bot.in_call_recording", recallBotId, { at: "2026-11-27T09:00:00Z" }));
    fakes.recall.statusChanges.set(recallBotId, [
      { code: "joining_call", subCode: null, at: "2026-11-27T08:59:00Z" },
      { code: "in_call_recording", subCode: null, at: "2026-11-27T09:00:00Z" },
      { code: "call_ended", subCode: "bot_kicked_from_call", at: "2026-11-27T09:12:00Z" },
      { code: "recording_done", subCode: null, at: "2026-11-27T09:12:01Z" },
      { code: "done", subCode: null, at: "2026-11-27T09:12:05Z" },
    ]);
    await runCron(new Date("2026-11-27T09:20:00Z"));

    const detail = await meetingDetailFor(cookie, meetingId);
    expect(detail.bot.status).toBe("done");
    expect(detail.botKickedAtMinute).toBe(12);
    expect(fakes.recall.mediaDeleted).toEqual([recallBotId]);
  });

  it("leaves bots alone while their meeting is still ahead or just starting", async () => {
    const { recallBotId } = await bookMeeting("ahead");
    fakes.recall.statusChanges.set(recallBotId, [{ code: "done", subCode: null, at: "2026-11-27T09:12:05Z" }]);
    await runCron(new Date("2026-11-27T08:50:00Z"));
    expect(fakes.recall.mediaDeleted).toEqual([]);
  });
});
