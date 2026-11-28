import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import * as alerts from "@/app/api/alerts/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import { fakes } from "@/adapters/fakes";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { request, signIn } from "./http";
import { NOW, attendee, calendarEvent, recurringSeries } from "./fixtures/calendar";

let cookie: string;

// Ten engineers at $100/hr. The alert threshold is the default $1,000.
const team = Array.from({ length: 10 }, (_, index) => `eng${index + 1}@acme.test`);
const ORGANIZER = team[0];

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  process.env.GOOGLE_WORKSPACE_DOMAIN = "acme.test";
  process.env.CRON_SECRET = "cron-secret";
  ({ cookie } = await signIn("founder@acme.test"));
  await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name: "Engineer", hourlyRate: "100" } }));
  const [band] = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  for (const [index, email] of team.entries()) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name: `Engineer ${index + 1}`, rateBandId: String(band.id) } }));
    fakes.slack.addUser(`U${index + 1}`, email);
  }
  await syncSlackUsers();
  // The org's first calendar sync never alerts; run it before each scenario.
  await runCron();
});

afterEach(() => {
  vi.useRealTimers();
});

async function runCron() {
  const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

async function syncSlackUsers() {
  const response = await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

/** A 90-minute meeting next Thursday organized by eng1: 6 engineers = $900, 9 = $1,350. */
function planning(invitees: number, overrides: Partial<GoogleCalendarEvent> = {}) {
  return calendarEvent({
    id: "planning",
    summary: "Q1 planning",
    startsAt: "2026-12-03T09:00:00Z",
    minutes: 90,
    organizer: { email: ORGANIZER },
    attendees: team.slice(0, invitees).map((email) => attendee(email)),
    ...overrides,
  });
}

describe("Slack user linking", () => {
  it("links roster people to Slack accounts by email and lists the rest as unlinked", async () => {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email: "new.hire@acme.test", name: "New Hire" } }));
    fakes.slack.addUser("UBOT", null, { isBot: true });
    fakes.slack.addUser("UGONE", "gone@acme.test", { deleted: true });
    fakes.slack.users.find((user) => user.id === "U2")!.email = "ENG2@Acme.test";
    const result = await syncSlackUsers();

    const roster = await (await people.GET(request("/api/people", { cookie }))).json();
    const byEmail = Object.fromEntries(roster.map((row: { email: string }) => [row.email, row]));
    expect(byEmail["eng2@acme.test"]).toMatchObject({ slackLinked: true });
    expect(byEmail["new.hire@acme.test"]).toMatchObject({ slackLinked: false });
    expect(result.unlinked).toContain("new.hire@acme.test");
  });

  it("refuses the Slack sync route without the cron secret", async () => {
    expect((await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "nope" }))).status).toBe(401);
  });
});

describe("pre-meeting cost alert", () => {
  it("DMs the organizer exactly once when a meeting grows from 6 to 9 people past the threshold", async () => {
    fakes.calendar.addEvent(planning(6), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(0);

    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    await runCron();
    await runCron();

    expect(fakes.slack.sentDms).toHaveLength(1);
    expect(fakes.slack.sentDms[0].slackUserId).toBe("U1");
  });

  it("says what the meeting costs without any per-person figures", async () => {
    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    await runCron();
    const { text } = fakes.slack.sentDms[0].message;

    expect(text).toContain("Q1 planning");
    expect(text).toContain("9 people");
    expect(text).toContain("$900 an hour");
    expect(text).toContain("$1,350");
    expect(text).not.toMatch(/\$100\b/);
    expect(text).not.toMatch(/Engineer \d|eng\d+@/);
  });

  it("logs each alert with meeting, type, recipient and time", async () => {
    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    await runCron();
    const log = await (await alerts.GET(request("/api/alerts", { cookie }))).json();
    expect(log).toEqual([
      expect.objectContaining({ meetingTitle: "Q1 planning", type: "pre_meeting_threshold", recipientEmail: ORGANIZER, cost: 1350, sentAt: NOW.toISOString() }),
    ]);
  });

  it("alerts again only when the cost grows beyond what was already alerted", async () => {
    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    await runCron();
    fakes.calendar.addEvent(planning(8), [ORGANIZER]);
    await runCron();
    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(1);

    fakes.calendar.addEvent(planning(10), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(2);
  });

  it("does not count declined invitees toward the threshold", async () => {
    const attendees = team.slice(0, 9).map((email, index) => attendee(email, index >= 6 ? "declined" : "accepted"));
    fakes.calendar.addEvent(planning(9, { attendees }), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(0);
  });

  it("never alerts about meetings that already happened", async () => {
    fakes.calendar.addEvent(calendarEvent({ id: "past", summary: "Yesterday", startsAt: "2026-11-24T09:00:00Z", minutes: 90, organizer: { email: ORGANIZER }, attendees: team.slice(0, 9).map((email) => attendee(email)) }), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms.map((dm) => dm.message.text).join()).not.toContain("Yesterday");
  });

  it("skips organizers who are not in Slack or not internal, without logging", async () => {
    fakes.slack.users = fakes.slack.users.filter((user) => user.id !== "U1");
    await syncSlackUsers();
    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    fakes.calendar.addEvent(planning(9, { id: "vendor", summary: "Vendor pitch", organizer: { email: "rep@vendor.test" } }), [team[1]]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(0);
    expect(await (await alerts.GET(request("/api/alerts", { cookie }))).json()).toEqual([]);
  });

  it("alerts once for a recurring series, not for every new instance", async () => {
    const weekly = recurringSeries({
      id: "allhands",
      summary: "Weekly all-hands",
      rrule: "FREQ=WEEKLY;BYDAY=TU",
      minutes: 90,
      dates: ["2026-12-01", "2026-12-08"],
      attendeesOn: () => team.slice(0, 9).map((email) => attendee(email)),
    });
    for (const instance of weekly.instances) fakes.calendar.addEvent({ ...instance, organizer: { email: ORGANIZER } }, [ORGANIZER]);
    fakes.calendar.masters.set(weekly.master.id, weekly.master);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(1);
    expect(fakes.slack.sentDms[0].message.text).toContain("every week");
  });
});

describe("Slack failures", () => {
  it("keeps syncing when a DM fails, logs nothing, and tries again on the next growth", async () => {
    const send = fakes.slack.sendDm.bind(fakes.slack);
    fakes.slack.sendDm = async () => {
      throw new Error("Slack chat.postMessage failed: ratelimited");
    };
    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    const result = await runCron();
    expect(result.errors).toEqual([expect.objectContaining({ message: expect.stringContaining("ratelimited") })]);
    expect(await (await alerts.GET(request("/api/alerts", { cookie }))).json()).toEqual([]);

    fakes.slack.sendDm = send;
    fakes.calendar.addEvent(planning(10), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(1);
  });
});

describe("threshold changes", () => {
  it("does not alert about existing meetings when the threshold is lowered, only when one grows", async () => {
    fakes.calendar.addEvent(planning(6), [ORGANIZER]);
    await runCron();
    const settings = await import("@/app/api/settings/route");
    const current = await (await settings.GET(request("/api/settings", { cookie }))).json();
    await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...current, alertThreshold: 800 } }));

    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(0);

    fakes.calendar.addEvent(planning(7), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(1);
  });
});

describe("first calendar sync", () => {
  it("does not alert about meetings that already existed when the calendar was first connected", async () => {
    const { db } = await import("@/db/client");
    const { orgSettings, meeting } = await import("@/db/schema");
    await db.delete(meeting);
    await db.update(orgSettings).set({ calendarFirstSyncedAt: null });

    fakes.calendar.addEvent(planning(9), [ORGANIZER]);
    await runCron();
    expect(fakes.slack.sentDms).toHaveLength(0);
  });
});

