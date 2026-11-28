import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as purgeCron from "@/app/api/cron/purge-transcripts/route";
import { cannedExtraction, fakes } from "@/adapters/fakes";
import { db } from "@/db/client";
import { extraction } from "@/db/schema";
import { extractMeeting } from "@/lib/extraction";
import { EXTRACTION_SYSTEM_PROMPT, ExtractionOutput } from "@/lib/extraction-schema";
import { request, signIn } from "./http";
import { transcriptFiles } from "./recall-webhook";
import { AFTER_MEETING, holdMeeting, meetingDetailFor, runCron, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;

beforeEach(async () => {
  ({ cookie } = await setUpRecordedMeetings());
});

afterEach(() => {
  vi.useRealTimers();
});

const MINUTE = 60_000;
const later = (minutes: number) => new Date(AFTER_MEETING.getTime() + minutes * MINUTE);

const conversation: Parameters<typeof transcriptFiles>[0] = [
  ["Asha Rao", 5, 20, "Let's ship the pricing page on Friday"],
  ["Rohan's iPhone", 65, 70, "I can own the copy changes"],
  ["Chen Li", 71, 80, "Agreed, Friday it is"],
];

async function storedRow(meetingId: number) {
  const [row] = await db.select().from(extraction);
  expect(row?.meetingId).toBe(meetingId);
  return row;
}

describe("extracting what a meeting produced", () => {
  it("runs once the bot is done and shows the result on the meeting", async () => {
    const { meetingId } = await holdMeeting("ok", { transcript: conversation });
    const detail = await meetingDetailFor(cookie, meetingId);

    expect(detail.extraction).toEqual({
      status: "done",
      summary: "The team reviewed the planning board and agreed the order of next sprint's work.",
      decisions: ["Ship the billing export before the onboarding redesign."],
      actionItems: [{ text: "Write the billing export spec.", owner: null, ownerOnRoster: false, dueDate: null }],
      openQuestions: ["Who owns the onboarding redesign after the reorg?"],
      topics: [
        { name: "Sprint priorities", sharePercent: 70 },
        { name: "Hiring", sharePercent: 30 },
      ],
      model: "claude-opus-5-5",
      extractedAt: AFTER_MEETING.toISOString(),
    });
  });

  it("sends the model the transcript with timestamps, the meeting date and the attendees", async () => {
    await holdMeeting("input", { transcript: conversation });

    expect(fakes.llm.calls).toHaveLength(1);
    expect(fakes.llm.calls[0]).toEqual({
      meetingTitle: "Review input",
      meetingDate: "2026-11-27",
      attendeeNames: ["Asha Rao", "Ben Okafor", "Chen Li", "Rohan Iyer", "Rohan's iPhone"],
      transcript: ["[00:05] Asha Rao: Let's ship the pricing page on Friday", "[01:05] Rohan's iPhone: I can own the copy changes", "[01:11] Chen Li: Agreed, Friday it is"].join("\n"),
    });
  });

  it("records the model that actually answered, which may be a fallback", async () => {
    fakes.llm.model = "claude-opus-5";
    const { meetingId } = await holdMeeting("fallback", { transcript: conversation });
    expect((await meetingDetailFor(cookie, meetingId)).extraction.model).toBe("claude-opus-5");
  });

  it("resolves action item owners to roster people where it can", async () => {
    fakes.llm.nextExtraction = {
      ...cannedExtraction(),
      actionItems: [
        { text: "Own the copy changes.", owner: "Rohan", dueDate: "2026-12-04" },
        { text: "Send the pricing to legal.", owner: "Priya Shah", dueDate: null },
        { text: "Book the launch room.", owner: null, dueDate: null },
      ],
    };
    const { meetingId } = await holdMeeting("owners", { transcript: conversation });

    expect((await meetingDetailFor(cookie, meetingId)).extraction.actionItems).toEqual([
      { text: "Own the copy changes.", owner: "Rohan Iyer", ownerOnRoster: true, dueDate: "2026-12-04" },
      { text: "Send the pricing to legal.", owner: "Priya Shah", ownerOnRoster: false, dueDate: null },
      { text: "Book the launch room.", owner: null, ownerOnRoster: false, dueDate: null },
    ]);
    expect((await storedRow(meetingId)).actionItems?.map((item) => item.ownerName)).toEqual(["Rohan", "Priya Shah", null]);
  });

  it("scales rough topic shares so they add up to 100", async () => {
    fakes.llm.nextExtraction = { ...cannedExtraction(), topics: [{ name: "Pricing", sharePercent: 60 }, { name: "Launch", sharePercent: 60 }] };
    const { meetingId } = await holdMeeting("shares", { transcript: conversation });
    expect((await meetingDetailFor(cookie, meetingId)).extraction.topics).toEqual([
      { name: "Pricing", sharePercent: 50 },
      { name: "Launch", sharePercent: 50 },
    ]);
  });

  it("skips meetings with no transcript, such as when the bot was removed", async () => {
    const { meetingId } = await holdMeeting("kicked", { subCode: "bot_kicked_from_call", endedAt: "2026-11-27T09:10:00Z" });
    await runCron(later(20));

    expect(fakes.llm.calls).toHaveLength(0);
    expect((await meetingDetailFor(cookie, meetingId)).extraction).toEqual({ status: "none" });
  });

  it("doesn't extract twice, whether the cron or a repeated trigger comes after the webhook", async () => {
    const { meetingId } = await holdMeeting("once", { transcript: conversation });
    await runCron(later(20));
    expect(await extractMeeting(meetingId, later(25))).toBe("skipped");
    expect(fakes.llm.calls).toHaveLength(1);
  });

  it("keeps the extraction after the transcript is purged", async () => {
    const { meetingId } = await holdMeeting("kept", { transcript: conversation });
    vi.setSystemTime(new Date(AFTER_MEETING.getTime() + 31 * 24 * 60 * MINUTE));
    await purgeCron.GET(request("/api/cron/purge-transcripts", { bearer: "cron-secret" }));
    ({ cookie } = await signIn("founder@acme.test")); // the earlier session has expired by now

    const detail = await meetingDetailFor(cookie, meetingId);
    expect(detail.transcript.status).toBe("expired");
    expect(detail.extraction).toMatchObject({ status: "done", decisions: ["Ship the billing export before the onboarding redesign."] });
  });
});

describe("when extraction goes wrong", () => {
  it.each([
    ["a required field is missing", { ...cannedExtraction(), summary: undefined }],
    ["a due date isn't a date", { ...cannedExtraction(), actionItems: [{ text: "Ship it.", owner: null, dueDate: "Friday" }] }],
    ["a topic share is out of range", { ...cannedExtraction(), topics: [{ name: "Pricing", sharePercent: 140 }] }],
    ["the summary is blank", { ...cannedExtraction(), summary: "  " }],
  ])("rejects the whole output when %s, storing nothing partial", async (_case, output) => {
    fakes.llm.nextExtraction = output;
    const { meetingId } = await holdMeeting("bad", { transcript: conversation });

    const detail = await meetingDetailFor(cookie, meetingId);
    expect(detail.extraction).toMatchObject({ status: "failed", retrying: true });
    expect(detail.extraction.error).toMatch(/didn't match the schema/);
    const row = await storedRow(meetingId);
    expect([row.summary, row.decisions, row.actionItems, row.openQuestions, row.topics, row.model]).toEqual([null, null, null, null, null, null]);
  });

  it("retries a failure from the cron and stores the result once the model answers properly", async () => {
    fakes.llm.nextExtraction = { decisions: "not a list" };
    const { meetingId } = await holdMeeting("retry", { transcript: conversation });
    fakes.llm.nextExtraction = cannedExtraction();
    await runCron(later(20));

    expect(fakes.llm.calls).toHaveLength(2);
    expect((await meetingDetailFor(cookie, meetingId)).extraction.status).toBe("done");
  });

  it("records an API error and retries it", async () => {
    fakes.llm.failWith = new Error("529 overloaded");
    const { meetingId } = await holdMeeting("api", { transcript: conversation });
    expect((await meetingDetailFor(cookie, meetingId)).extraction).toEqual({ status: "failed", error: "529 overloaded", retrying: true });

    fakes.llm.failWith = null;
    await runCron(later(20));
    expect((await meetingDetailFor(cookie, meetingId)).extraction.status).toBe("done");
  });

  it("stops after three attempts", async () => {
    fakes.llm.failWith = new Error("The model declined to extract.");
    const { meetingId } = await holdMeeting("stuck", { transcript: conversation });
    for (const minutes of [20, 40, 60, 80]) await runCron(later(minutes));

    expect(fakes.llm.calls).toHaveLength(3);
    expect((await meetingDetailFor(cookie, meetingId)).extraction).toMatchObject({ status: "failed", retrying: false });
  });

  it("takes over a claim abandoned mid-call, but not one still in progress", async () => {
    const { meetingId } = await holdMeeting("claim", { transcript: conversation });
    await db.update(extraction).set({ status: "running", startedAt: later(15), summary: null });

    await runCron(later(20));
    expect(await extractMeeting(meetingId, later(20))).toBe("skipped");
    expect(fakes.llm.calls).toHaveLength(1);
    expect((await meetingDetailFor(cookie, meetingId)).extraction).toEqual({ status: "running" });

    await runCron(later(30));
    expect(fakes.llm.calls).toHaveLength(2);
    expect((await meetingDetailFor(cookie, meetingId)).extraction.status).toBe("done");
  });
});

describe("no verdict on the meeting's value", () => {
  const VERDICT = /worth|async|verdict|recommend|productiv|should|score|rating|necessary|waste/i;

  function keysOf(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(keysOf);
    if (value && typeof value === "object") return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
    return [];
  }

  it("has no field in the schema sent to the model that could carry one", () => {
    const schema = z.toJSONSchema(ExtractionOutput);
    const fieldNames = keysOf(schema).filter((key) => !["type", "properties", "items", "required", "additionalProperties", "description", "$schema", "anyOf"].includes(key));
    expect(fieldNames.filter((key) => VERDICT.test(key))).toEqual([]);
  });

  it("has no field in what the meeting page renders that could carry one", async () => {
    const { meetingId } = await holdMeeting("fields", { transcript: conversation });
    expect(keysOf((await meetingDetailFor(cookie, meetingId)).extraction).filter((key) => VERDICT.test(key))).toEqual([]);
  });

  it("tells the model not to judge the meeting", () => {
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/Never say or imply whether the meeting was worth it/);
    expect(EXTRACTION_SYSTEM_PROMPT).toMatch(/asynchronous/);
  });
});
