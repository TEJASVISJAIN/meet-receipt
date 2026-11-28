import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import * as settings from "@/app/api/settings/route";
import { fakes } from "@/adapters/fakes";
import type { SlackMessage } from "@/adapters/types";
import { db } from "@/db/client";
import { alert } from "@/db/schema";
import { request } from "./http";
import { attendee, calendarEvent } from "./fixtures/calendar";
import { validSettings } from "./fixtures/settings";
import { transcriptFiles } from "./recall-webhook";
import { AFTER_MEETING, ASHA, BEN, CHEN, MEETING_START, ROHAN, holdMeeting, meetingDetailFor, runCron, setUpRecordedMeetings, type HoldOptions } from "./recorded-meeting";

let cookie: string;
const FOUNDER = "founder@acme.test";
const SLACK_ID: Record<string, string> = { [ASHA]: "UASHA", [BEN]: "UBEN", [CHEN]: "UCHEN", [ROHAN]: "UROHAN", [FOUNDER]: "UFOUNDER" };

beforeEach(async () => {
  ({ cookie } = await setUpRecordedMeetings());
  for (const [email, id] of Object.entries(SLACK_ID)) fakes.slack.addUser(id, email);
  expect((await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }))).status).toBe(200);
});

afterEach(() => {
  vi.useRealTimers();
});

const MINUTE = 60_000;
const later = (minutes: number) => new Date(AFTER_MEETING.getTime() + minutes * MINUTE);
const at = (minutesIn: number) => new Date(Date.parse(MEETING_START) + minutesIn * MINUTE).toISOString();

const conversation: Parameters<typeof transcriptFiles>[0] = [
  ["Asha Rao", 0, 120, "Let's ship the pricing page on Friday"],
  ["Ben Okafor", 120, 180, "I'll take the copy"],
];

function dmsTo(email: string): SlackMessage[] {
  return fakes.slack.sentDms.filter((dm) => dm.slackUserId === SLACK_ID[email]).map((dm) => dm.message);
}
function onlyDmTo(email: string): string {
  const dms = dmsTo(email);
  expect(dms).toHaveLength(1);
  return JSON.stringify(dms[0]);
}
function blockText(message: SlackMessage, heading: string): string | undefined {
  const blocks = (message.blocks ?? []) as { text?: { text: string } }[];
  return blocks.map((block) => block.text?.text).find((text) => text?.startsWith(`*${heading}*`))?.slice(heading.length + 3);
}
async function setThreshold(alertThreshold: number) {
  await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, loadedMultiplier: 1, founderAllowlist: [FOUNDER], alertThreshold } }));
}
async function alertRows() {
  return db.select({ type: alert.type, recipientEmail: alert.recipientEmail, meetingId: alert.meetingId }).from(alert);
}

describe("receipts for a recorded meeting", () => {
  it("sends attendees their receipt and the organizer theirs, logging each as an alert", async () => {
    const { meetingId } = await holdMeeting("ok", { transcript: conversation });

    expect(dmsTo(ASHA)).toHaveLength(1);
    for (const email of [BEN, CHEN, ROHAN]) expect(dmsTo(email)).toHaveLength(1);
    expect(dmsTo(FOUNDER)).toHaveLength(0); // $300 is under the $1,000 threshold
    expect((await alertRows()).sort((a, b) => a.recipientEmail.localeCompare(b.recipientEmail))).toEqual([
      { type: "receipt_organizer", recipientEmail: ASHA, meetingId },
      { type: "receipt_attendee", recipientEmail: BEN, meetingId },
      { type: "receipt_attendee", recipientEmail: CHEN, meetingId },
      { type: "receipt_attendee", recipientEmail: ROHAN, meetingId },
    ]);
    const detail = await meetingDetailFor(cookie, meetingId);
    expect(detail.receipts.map((receipt: { name: string; type: string }) => `${receipt.name}: ${receipt.type}`).sort()).toEqual([
      "Asha Rao: receipt_organizer",
      "Ben Okafor: receipt_attendee",
      "Chen Li: receipt_attendee",
      "Rohan Iyer: receipt_attendee",
    ]);
  });

  it("gives attendees the total, durations and outcome, but no per-person figure or speaking share", async () => {
    await holdMeeting("attendee", { transcript: conversation });
    const dm = onlyDmTo(BEN);

    expect(dm).toContain("*$300* in people's time");
    expect(dm).toContain("scheduled 30 min, actual 30 min");
    expect(dm).toContain("Ship the billing export before the onboarding redesign.");
    expect(dm).toContain("*Action items*");
    expect(dm).toContain("*Open questions*");
    expect(dm).not.toMatch(/\/hr|\$120|\$240|\$60\b|Speaking share|Asha Rao \d|Attendance|Breakdown/);
  });

  it("gives the organizer named speaking share and an attendance line with counts, not names", async () => {
    const stretches: HoldOptions["stretches"] = [
      ["Asha Rao", at(0), at(30)],
      ["Ben Okafor", at(6), at(20)],
      ["Chen Li", at(6), at(22)],
      ["Rohan Iyer", at(7), at(27)], // three minutes early is within the five-minute grace
    ];
    await holdMeeting("organizer", { transcript: conversation, stretches });
    const [dm] = dmsTo(ASHA);

    expect(blockText(dm, "Speaking share")).toBe("Asha Rao 67% · Ben Okafor 33%");
    expect(blockText(dm, "Attendance")).toBe("Started 6 minutes late, 2 people left before the end");
    expect(JSON.stringify(dm)).not.toMatch(/\/hr|Breakdown/);
  });

  it("adds poll buttons for people who were in the meeting", async () => {
    const { meetingId } = await holdMeeting("poll", { transcript: conversation });
    const actions = (dmsTo(BEN)[0].blocks as { type: string; block_id?: string; elements?: { action_id: string }[] }[]).find((block) => block.type === "actions");
    expect(actions?.block_id).toBe(`poll:${meetingId}`);
    expect(actions?.elements?.map((button) => button.action_id)).toEqual(["poll_worth", "poll_partly", "poll_not"]);
  });

  it("sends each receipt once, however often the cron runs", async () => {
    await holdMeeting("once", { transcript: conversation });
    await runCron(later(20));
    await runCron(later(40));
    expect(fakes.slack.sentDms).toHaveLength(4);
    expect(await alertRows()).toHaveLength(4);
  });

  it("retries a receipt whose DM failed on the next cron run", async () => {
    const send = fakes.slack.sendDm.bind(fakes.slack);
    let failing = true;
    fakes.slack.sendDm = async (id, message) => {
      if (failing && id === SLACK_ID[BEN]) throw new Error("ratelimited");
      return send(id, message);
    };
    await holdMeeting("retry", { transcript: conversation });
    expect(dmsTo(BEN)).toHaveLength(0);
    expect((await alertRows()).map((row) => row.recipientEmail)).not.toContain(BEN);

    failing = false;
    const result = await runCron(later(20));
    expect(result.receiptsSent).toBe(1);
    expect(dmsTo(BEN)).toHaveLength(1);
  });

  it("waits while extraction is still retrying, then sends without it once retries run out", async () => {
    fakes.llm.failWith = new Error("529 overloaded");
    await holdMeeting("wait", { transcript: conversation });
    expect(fakes.slack.sentDms).toHaveLength(0);

    await runCron(later(20));
    expect(fakes.slack.sentDms).toHaveLength(0);
    await runCron(later(40)); // third and last attempt fails
    expect(onlyDmTo(BEN)).toContain("Decisions and action items aren't available for this meeting.");
  });

  it("notes when the team removed the bot, omits the summary and the poll", async () => {
    await holdMeeting("kicked", { subCode: "bot_kicked_from_call", endedAt: "2026-11-27T09:10:00Z" });
    const dm = onlyDmTo(BEN);
    expect(dm).toContain("Recording stopped by the team at 10 minutes");
    expect(dm).toContain("from the calendar");
    expect(dm).not.toMatch(/Ship the billing export|"actions"/);
  });
});

describe("the founder alert", () => {
  it("goes to founders when the recorded cost is over the threshold, with the breakdown and flags", async () => {
    await setThreshold(100);
    const stretches: HoldOptions["stretches"] = [
      ["Asha Rao", at(0), at(30)],
      ["Ben Okafor", at(0), at(30)],
      ["Chen Li", at(0), at(30)],
      ["Rohan's iPhone", at(0), at(30)],
    ];
    await holdMeeting("over", { transcript: conversation, stretches });
    const [dm] = dmsTo(FOUNDER);

    expect(blockText(dm, "Breakdown")).toBe(
      ["• Chen Li: 30 min × $240.00/hr = $120.00", "• Asha Rao: 30 min × $120.00/hr = $60.00", "• Ben Okafor: 30 min × $120.00/hr = $60.00", "• Rohan Iyer: 0 min × $120.00/hr = $0.00"].join("\n"),
    );
    expect(blockText(dm, "Flags")).toBe("• Someone in the call isn't matched to the roster yet");
    expect(JSON.stringify(dm)).toContain("Over your $100 threshold");
    const rows = await alertRows();
    expect(rows.find((row) => row.recipientEmail === FOUNDER)?.type).toBe("founder_cost_alert");
    expect(rows.filter((row) => row.recipientEmail === ASHA).map((row) => row.type).sort()).toEqual(["pre_meeting_threshold", "receipt_organizer"]); // the organizer still gets theirs
  });

  it("replaces the founder's own attendee receipt rather than sending both", async () => {
    await setThreshold(100);
    await holdMeeting("founder-attends", {
      transcript: conversation,
      event: { attendees: [ASHA, BEN, CHEN, ROHAN, FOUNDER].map((email) => attendee(email)) },
      stretches: [["Asha Rao", at(0), at(30)], ["Ben Okafor", at(0), at(30)], ["Founder", at(0), at(30)]],
    });
    expect(dmsTo(FOUNDER)).toHaveLength(1);
    expect(JSON.stringify(dmsTo(FOUNDER)[0])).toContain("*Breakdown*");
  });
});

describe("meetings that get little or nothing", () => {
  it("sends nothing for a 1:1", async () => {
    fakes.calendar.addEvent(calendarEvent({ id: "one-on-one", startsAt: "2026-11-26T09:00:00Z", minutes: 30, organizer: { email: ASHA }, attendees: [attendee(ASHA), attendee(BEN)] }), [ASHA]);
    await runCron(new Date("2026-11-26T08:00:00Z"));
    await runCron(new Date("2026-11-26T10:00:00Z"));
    expect(fakes.slack.sentDms).toHaveLength(0);
  });

  it("sends only the organizer receipt for an unrecorded external meeting over the threshold", async () => {
    fakes.calendar.addEvent(
      calendarEvent({
        id: "customer",
        summary: "Customer workshop",
        startsAt: "2026-11-26T09:00:00Z",
        minutes: 240,
        organizer: { email: ASHA },
        attendees: [ASHA, BEN, CHEN, ROHAN, "buyer@customer.test"].map((email) => attendee(email)),
      }),
      [ASHA],
    );
    // First seen after it ended, so no pre-meeting alert muddies the count.
    await runCron(new Date("2026-11-26T14:00:00Z"));

    expect(fakes.slack.sentDms.map((dm) => dm.slackUserId)).toEqual([SLACK_ID[ASHA]]);
    const dm = JSON.stringify(dmsTo(ASHA)[0]);
    expect(dm).toContain("*$2,400* in people's time, from the calendar");
    expect(dm).not.toMatch(/"actions"|Breakdown/);
    expect(await alertRows()).toEqual([{ type: "receipt_organizer", recipientEmail: ASHA, meetingId: expect.any(Number) }]);
  });

  it("never sends receipts for meetings that ended before the calendar was first connected", async () => {
    await setThreshold(100);
    fakes.calendar.addEvent(
      // Ended at 11:00 on Nov 25, an hour before the first sync at noon, but inside the 48-hour send window.
      calendarEvent({ id: "old", startsAt: "2026-11-25T07:00:00Z", minutes: 240, organizer: { email: ASHA }, attendees: [ASHA, BEN, CHEN].map((email) => attendee(email)) }),
      [ASHA],
    );
    await runCron(new Date("2026-11-25T13:00:00Z"));
    expect(fakes.slack.sentDms).toHaveLength(0);
  });

  it("skips people who aren't linked to Slack", async () => {
    fakes.slack.users = fakes.slack.users.filter((user) => user.email !== CHEN);
    await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));
    await holdMeeting("unlinked", { transcript: conversation });
    expect(fakes.slack.sentDms).toHaveLength(3);
  });
});
