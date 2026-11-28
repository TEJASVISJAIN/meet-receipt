import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as digestCron from "@/app/api/cron/digest/route";
import * as people from "@/app/api/people/route";
import * as settings from "@/app/api/settings/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import * as interactivity from "@/app/api/slack/interactivity/route";
import { fakes } from "@/adapters/fakes";
import type { SlackMessage } from "@/adapters/types";
import { db } from "@/db/client";
import { digestRun } from "@/db/schema";
import { sql } from "drizzle-orm";
import { dueDigestPeriod } from "@/lib/digest";
import { recordVote } from "@/lib/poll";
import { getSettings } from "@/lib/settings";
import { request } from "./http";
import { attendee, datesEndingOn, recurringSeries } from "./fixtures/calendar";
import { validSettings } from "./fixtures/settings";
import { ASHA, BEN, CHEN, MEETING_START, ROHAN, holdMeeting, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;
const FOUNDER = "founder@acme.test";
const COFOUNDER = "cofounder@acme.test";
const SLACK_ID: Record<string, string> = { [ASHA]: "UASHA", [BEN]: "UBEN", [CHEN]: "UCHEN", [ROHAN]: "UROHAN", [FOUNDER]: "UFOUNDER", [COFOUNDER]: "UCOFOUNDER" };
// Org timezone Asia/Kolkata (UTC+5:30). Monday Nov 30 08:00 there is 02:30 UTC; the period is Mon Nov 23 to Sun Nov 29.
const DIGEST_DUE = new Date("2026-11-30T02:30:00Z");

/** A weekly three-person standup (no Meet link, so never recorded), twelve Tuesdays up to Nov 24. */
function addStandupSeries() {
  const series = recurringSeries({
    id: "standup",
    summary: "Tuesday standup",
    rrule: "FREQ=WEEKLY;BYDAY=TU",
    dates: datesEndingOn("2026-11-24", 12),
    attendeesOn: () => [ASHA, BEN, CHEN].map((email) => attendee(email)),
  });
  for (const instance of series.instances) fakes.calendar.addEvent(instance, [ASHA]);
  fakes.calendar.masters.set(series.master.id, series.master);
}

async function configure(overrides: Partial<typeof validSettings> & { digestChannel?: string } = {}) {
  const response = await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, loadedMultiplier: 1, alertThreshold: 1000, ...overrides } }));
  expect(response.status).toBe(200);
}

async function linkSlack() {
  for (const [email, id] of Object.entries(SLACK_ID)) fakes.slack.addUser(id, email);
  expect((await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }))).status).toBe(200);
}

async function runDigest(at: Date) {
  vi.setSystemTime(at);
  const response = await digestCron.GET(request("/api/cron/digest", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

function sectionText(message: SlackMessage, heading: string): string {
  const blocks = (message.blocks ?? []) as { text?: { text: string } }[];
  const found = blocks.map((block) => block.text?.text ?? "").find((text) => text.startsWith(`*${heading}*`));
  if (found === undefined) throw new Error(`no section "${heading}"`);
  return found.slice(heading.length + 3);
}
const allText = (message: SlackMessage) => JSON.stringify(message);

afterEach(() => {
  vi.useRealTimers();
});

describe("when the digest is due", () => {
  const monday8 = { digestDay: "monday", digestTime: "08:00", timezone: "Asia/Kolkata" };

  it("is due from the digest time in the org's timezone, for the week before, and not after a day", () => {
    expect(dueDigestPeriod(new Date("2026-11-30T02:29:00Z"), monday8)).toBeNull();
    expect(dueDigestPeriod(DIGEST_DUE, monday8)).toEqual({
      start: new Date("2026-11-22T18:30:00Z"),
      end: new Date("2026-11-29T18:30:00Z"),
      sendAt: DIGEST_DUE,
    });
    expect(dueDigestPeriod(new Date("2026-12-01T02:29:00Z"), monday8)?.sendAt).toEqual(DIGEST_DUE);
    expect(dueDigestPeriod(new Date("2026-12-01T02:31:00Z"), monday8)).toBeNull();
  });

  it("handles the week a daylight-saving change falls in", () => {
    // New York leaves daylight time on Sunday Nov 1, 2026.
    expect(dueDigestPeriod(new Date("2026-11-02T13:00:00Z"), { digestDay: "monday", digestTime: "08:00", timezone: "America/New_York" })).toEqual({
      start: new Date("2026-10-26T04:00:00Z"),
      end: new Date("2026-11-02T05:00:00Z"),
      sendAt: new Date("2026-11-02T13:00:00Z"),
    });
  });

  it("lands on the right instant for a digest time just after the clocks go back", () => {
    // 03:00 on Sunday Nov 1 in New York is after the 02:00 fall-back, so it's 08:00 UTC, not 07:00.
    expect(dueDigestPeriod(new Date("2026-11-01T08:00:00Z"), { digestDay: "sunday", digestTime: "03:00", timezone: "America/New_York" })?.sendAt).toEqual(new Date("2026-11-01T08:00:00Z"));
    expect(dueDigestPeriod(new Date("2026-11-01T07:30:00Z"), { digestDay: "sunday", digestTime: "03:00", timezone: "America/New_York" })).toBeNull();
  });

  it("follows the configured day and time", () => {
    expect(dueDigestPeriod(new Date("2026-11-27T10:00:00Z"), { digestDay: "friday", digestTime: "17:00", timezone: "UTC" })).toBeNull();
    expect(dueDigestPeriod(new Date("2026-11-27T17:00:00Z"), { digestDay: "friday", digestTime: "17:00", timezone: "UTC" })?.start).toEqual(new Date("2026-11-20T00:00:00Z"));
  });
});

describe("the digest for a week with a bit of everything", () => {
  let message: SlackMessage;
  let planningId: number;

  beforeEach(async () => {
    addStandupSeries();
    ({ cookie } = await setUpRecordedMeetings());
    await configure();
    await linkSlack();
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email: "new.hire@acme.test", name: "New Hire" } }));
    const at = (minutes: number) => new Date(Date.parse(MEETING_START) + minutes * 60_000).toISOString();
    ({ meetingId: planningId } = await holdMeeting("planning", {
      transcript: [["Asha Rao", 0, 60, "Let's ship it"]],
      stretches: [["Asha Rao", at(0), at(40)], ["Ben Okafor", at(0), at(40)], ["Chen Li", at(0), at(40)], ["Rohan's iPhone", at(0), at(40)]],
      endedAt: at(40),
    }));
    for (const [email, value] of [[ASHA, "not"], [BEN, "partly"], [CHEN, "not"]] as const) expect(await recordVote(planningId, SLACK_ID[email], value, new Date())).toBe("recorded");

    expect((await runDigest(DIGEST_DUE)).status).toBe("sent");
    const dms = fakes.slack.sentDms.filter((dm) => dm.slackUserId === SLACK_ID[FOUNDER]);
    expect(dms).toHaveLength(1);
    message = dms[0].message;
  });

  it("leads with last week's total and how much of it was recorded", () => {
    // Standup Tue Nov 24: two engineers and the lead for an hour, $480 scheduled (the week before was $480 too).
    // Planning Fri Nov 27: recorded, Asha, Ben and Chen for 40 minutes (Rohan only as an unmatched phone), $320 actual.
    expect(allText(message)).toContain("*Your team spent $800 in meetings last week* (Mon, Nov 23 to Sun, Nov 29), across 2 priced meetings. Up 67% on the week before.");
    expect(allText(message)).toContain("1 of 2 meetings were recorded and use actual attendance; the rest use the calendar.");
    expect(allText(message)).toContain("Last 90 days: about $6,080, and the five biggest recurring series account for 95% of it.");
  });

  it("lists the most expensive meetings, marking calendar-only ones", () => {
    const lines = sectionText(message, "Most expensive meetings").split("\n");
    expect(lines[0]).toMatch(/^1\. <http:\/\/localhost:3000\/meetings\/\d+\|Tuesday standup> · Tue, Nov 24 · \$480 \(scheduled\)$/);
    expect(lines[1]).toBe(`2. <http://localhost:3000/meetings/${planningId}|Review planning> · Fri, Nov 27 · $320`);
    expect(lines).toHaveLength(2);
  });

  it("lists series by yearly run rate with the month-over-month trend", () => {
    expect(sectionText(message, "Recurring series by yearly run rate")).toBe("• <http://localhost:3000/series/standup|Tuesday standup> · $24,960/yr · flat month over month");
  });

  it("shows the scheduled-versus-actual gap", () => {
    expect(sectionText(message, "Biggest gaps between scheduled and actual")).toBe(`• <http://localhost:3000/meetings/${planningId}|Review planning> · Fri, Nov 27 · $320 actual vs $300 scheduled (+$20)`);
  });

  it("shows the lowest-rated meeting by aggregate only", () => {
    expect(sectionText(message, "Rated by the people in them, lowest first")).toBe(`• <http://localhost:3000/meetings/${planningId}|Review planning> · 0 worth it · 1 partly · 2 not worth it (3 answers)`);
  });

  it("lists people without a band and unmatched names", () => {
    expect(sectionText(message, "People without a rate band")).toBe("Founder, New Hire: priced at the median rate until you set one.");
    expect(sectionText(message, "Names from calls that match nobody")).toBe("Rohan's iPhone. Match them on the meeting page and they're remembered.");
  });

  it("offers the alert threshold as a menu set to the current value", () => {
    const control = (message.blocks as { block_id?: string; accessory?: { action_id: string; initial_option: { value: string }; options: { value: string }[] } }[]).find((block) => block.block_id === "digest_threshold")!;
    expect(control.accessory?.action_id).toBe("digest_threshold");
    expect(control.accessory?.initial_option.value).toBe("1000");
    expect(control.accessory?.options.map((option) => option.value)).toEqual(["250", "500", "1000", "2000", "5000"]);
  });
});

describe("lowest rated", () => {
  it("orders meetings by their poll, least well rated first, leaving out any under three answers", async () => {
    ({ cookie } = await setUpRecordedMeetings());
    await configure();
    await linkSlack();
    const votes: [string, ("worth" | "partly" | "not")[]][] = [
      ["liked", ["worth", "worth", "worth"]],
      ["mixed", ["worth", "partly", "not"]],
      ["quiet", ["not", "not"]],
    ];
    for (const [name, values] of votes) {
      const { meetingId } = await holdMeeting(name, { transcript: [["Asha Rao", 0, 60, "hello"]] });
      for (const [index, value] of values.entries()) expect(await recordVote(meetingId, SLACK_ID[[ASHA, BEN, CHEN][index]], value, new Date())).toBe("recorded");
    }
    await runDigest(DIGEST_DUE);
    const lines = sectionText(fakes.slack.sentDms.find((dm) => dm.slackUserId === SLACK_ID[FOUNDER])!.message, "Rated by the people in them, lowest first").split("\n");
    expect(lines.map((line) => line.match(/\|([^>]+)>/)?.[1])).toEqual(["Review mixed", "Review liked"]);
  });
});

describe("sending", () => {
  beforeEach(async () => {
    ({ cookie } = await setUpRecordedMeetings());
    await linkSlack();
  });

  it("says so for each section when the week was empty", async () => {
    await configure();
    await db.execute(sql`update person set rate_band_id = (select min(id) from rate_band) where rate_band_id is null`);
    await runDigest(DIGEST_DUE);
    const [{ message }] = fakes.slack.sentDms;
    expect(sectionText(message, "Most expensive meetings")).toBe("_No priced meetings last week._");
    expect(sectionText(message, "Recurring series by yearly run rate")).toBe("_No recurring series yet._");
    expect(sectionText(message, "Biggest gaps between scheduled and actual")).toBe("_No recorded meetings last week, so no actuals to compare._");
    expect(sectionText(message, "Rated by the people in them, lowest first")).toBe("_No meeting last week reached three poll answers._");
    expect(sectionText(message, "People without a rate band")).toBe("_Everyone has a band._");
    expect(sectionText(message, "Names from calls that match nobody")).toBe("_Every name is matched._");
  });

  it("labels a week known only from calendars as scheduled, not observed", async () => {
    await configure();
    const { instances } = recurringSeries({ id: "sync", summary: "Sync", rrule: "FREQ=WEEKLY;BYDAY=FR", dates: ["2026-11-27"], attendeesOn: () => [ASHA, BEN].map((email) => attendee(email)) });
    fakes.calendar.addEvent(instances[0], [ASHA]);
    vi.setSystemTime(new Date("2026-11-27T12:00:00Z"));
    expect((await (await import("@/app/api/cron/calendar/route")).GET(request("/api/cron/calendar", { bearer: "cron-secret" }))).status).toBe(200);

    await runDigest(DIGEST_DUE);
    expect(allText(fakes.slack.sentDms[0].message)).toContain("Scheduled, not observed: every figure this week comes from calendars, none from a recording.");
  });

  it("asks for the channel ID, not its name, in settings", async () => {
    const response = await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, digestChannel: "#founders" } }));
    expect(response.status).toBe(400);
    await configure({ digestChannel: "" } as never);
    expect((await getSettings()).digestChannel).toBeNull();
  });

  it("DMs the only founder", async () => {
    await configure({ digestChannel: "C0DIGEST01" } as never);
    await runDigest(DIGEST_DUE);
    expect(fakes.slack.sentDms.map((dm) => dm.slackUserId)).toEqual([SLACK_ID[FOUNDER]]);
    expect(fakes.slack.channelPosts).toEqual([]);
  });

  it("posts once to the digest channel when there are two founders", async () => {
    await configure({ founderAllowlist: [FOUNDER, COFOUNDER], digestChannel: "C0DIGEST01" } as never);
    await runDigest(DIGEST_DUE);
    expect(fakes.slack.channelPosts.map((post) => post.channel)).toEqual(["C0DIGEST01"]);
    expect(fakes.slack.sentDms).toEqual([]);
    expect((await db.select({ destination: digestRun.destination }).from(digestRun))[0].destination).toBe("channel:C0DIGEST01");
  });

  it("DMs both founders, with a nudge, when two founders have no channel set", async () => {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email: COFOUNDER, name: "Co Founder" } }));
    await linkSlack();
    await configure({ founderAllowlist: [FOUNDER, COFOUNDER] });
    await runDigest(DIGEST_DUE);
    expect(fakes.slack.sentDms.map((dm) => dm.slackUserId).sort()).toEqual([SLACK_ID[COFOUNDER], SLACK_ID[FOUNDER]].sort());
    expect(allText(fakes.slack.sentDms[0].message)).toContain("Set a private channel in Settings to share one digest between founders");
  });

  it("sends once per period, however often the cron runs", async () => {
    await configure();
    expect((await runDigest(DIGEST_DUE)).status).toBe("sent");
    expect((await runDigest(new Date(DIGEST_DUE.getTime() + 15 * 60_000))).status).toBe("already_sent");
    expect((await runDigest(new Date(DIGEST_DUE.getTime() + 20 * 3_600_000))).status).toBe("already_sent");
    expect(fakes.slack.sentDms).toHaveLength(1);
    expect(await db.select().from(digestRun)).toHaveLength(1);
  });

  it("isn't sent before the digest time, and tries again later if Slack failed", async () => {
    await configure();
    expect((await runDigest(new Date(DIGEST_DUE.getTime() - 60_000))).status).toBe("not_due");
    const send = fakes.slack.sendDm.bind(fakes.slack);
    fakes.slack.sendDm = async () => {
      throw new Error("ratelimited");
    };
    expect((await runDigest(DIGEST_DUE)).status).toBe("failed");
    fakes.slack.sendDm = send;
    expect((await runDigest(new Date(DIGEST_DUE.getTime() + 15 * 60_000))).status).toBe("sent");
  });
});

describe("changing the threshold from the digest", () => {
  const SIGNING_SECRET = "slack-signing-secret";

  beforeEach(async () => {
    ({ cookie } = await setUpRecordedMeetings());
    process.env.SLACK_SIGNING_SECRET = SIGNING_SECRET;
    await linkSlack();
    await configure();
  });

  function choose(slackUserId: string, value: string) {
    const payload = {
      type: "block_actions",
      user: { id: slackUserId },
      actions: [{ action_id: "digest_threshold", block_id: "digest_threshold", type: "static_select", selected_option: { value } }],
      response_url: "https://hooks.slack.test/actions/digest",
    };
    const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac("sha256", SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest("hex")}`;
    return interactivity.POST(
      new NextRequest("http://localhost:3000/api/slack/interactivity", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
        body,
      }),
    );
  }

  it("updates the org's alert threshold when a founder picks a new value", async () => {
    expect((await choose(SLACK_ID[FOUNDER], "2000")).status).toBe(200);
    expect((await getSettings()).alertThreshold).toBe(2000);
    expect(fakes.slack.responses.at(-1)?.message).toEqual({ replace_original: false, text: "Alert threshold is now $2,000 per meeting." });
  });

  it("refuses anyone who isn't a founder, and values that aren't offered", async () => {
    await choose(SLACK_ID[BEN], "5000");
    expect(fakes.slack.responses.at(-1)?.message.text).toBe("Only founders can change the alert threshold.");
    await choose(SLACK_ID[FOUNDER], "1");
    expect(fakes.slack.responses.at(-1)?.message.text).toBe("That threshold isn't one of the options.");
    expect((await getSettings()).alertThreshold).toBe(1000);
  });
});
