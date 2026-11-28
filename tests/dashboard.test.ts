import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as meetingRecompute from "@/app/api/meetings/[id]/recompute/route";
import * as participantRoute from "@/app/api/participants/[id]/route";
import * as people from "@/app/api/people/route";
import * as personBand from "@/app/api/people/[id]/band/route";
import * as personSlack from "@/app/api/people/[id]/slack/route";
import * as rateBands from "@/app/api/rate-bands/route";
import * as rateBand from "@/app/api/rate-bands/[id]/route";
import * as seriesRecompute from "@/app/api/series/[id]/recompute/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import { fakes } from "@/adapters/fakes";
import { homeSummary } from "@/lib/home";
import { listMeetings } from "@/lib/meetings";
import { request } from "./http";
import { NOW, attendee, calendarEvent, datesEndingOn, recurringSeries } from "./fixtures/calendar";
import { ASHA, BEN, CHEN, MEETING_START, ROHAN, holdMeeting, meetingDetailFor, runCron, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;

afterEach(() => {
  vi.useRealTimers();
});

const params = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
const location = (response: Response) => {
  const url = new URL(response.headers.get("location")!);
  return `${url.pathname}${url.search}`;
};

async function bandId(name: string): Promise<number> {
  const bands = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  return bands.find((band: { name: string }) => band.name === name).id;
}
async function roster(): Promise<Record<string, { id: number; estimated: boolean; slackLinked: boolean }>> {
  const rows = await (await people.GET(request("/api/people", { cookie }))).json();
  return Object.fromEntries(rows.map((row: { email: string }) => [row.email, row]));
}
async function costOf(title: string) {
  const row = (await listMeetings({ includeUnpriced: true })).find((entry) => entry.title === title)!;
  return (await meetingDetailFor(cookie, row.id)) as { id: number; costScheduled: number; costActual: number | null; attendees: { email: string; rateSnapshot: number; costScheduled: number }[] };
}
/** Raises the Engineer band from $120 to $150 an hour. */
async function raiseEngineerRate() {
  const response = await rateBand.POST(request(`/api/rate-bands/${await bandId("Engineer")}`, { method: "POST", cookie, form: { name: "Engineer", hourlyRate: "150" } }), params(await bandId("Engineer")));
  expect(response.status).toBe(303);
}

describe("Home", () => {
  beforeEach(async () => {
    // Monday's and Tuesday's meetings have happened by Wednesday noon (NOW); Thursday's is still ahead.
    for (const [id, startsAt] of [["monday", "2026-11-23T10:00:00Z"], ["tuesday", "2026-11-24T10:00:00Z"], ["thursday", "2026-11-26T10:00:00Z"], ["last-week", "2026-11-20T10:00:00Z"]]) {
      fakes.calendar.addEvent(calendarEvent({ id, summary: `Sync ${id}`, startsAt, minutes: 60, organizer: { email: ASHA }, attendees: [ASHA, BEN, CHEN].map((email) => attendee(email)) }), [ASHA]);
    }
    ({ cookie } = await setUpRecordedMeetings());
  });

  it("shows this week's running total, what's still booked, and the top meetings so far", async () => {
    const summary = await homeSummary(NOW);
    // Each sync: two engineers at $120 and the lead at $240 for an hour = $480.
    expect(summary).toMatchObject({ weekStart: "2026-11-23T00:00:00.000Z", spentSoFar: 960, meetingsSoFar: 2, recordedSoFar: 0, bookedAhead: 480, meetingsAhead: 1 });
    expect(summary.topMeetings.map((row) => row.title)).toEqual(["Sync monday", "Sync tuesday"]);
  });

  it("lists the to-dos: unmatched names, people without a band, people not in Slack", async () => {
    fakes.slack.addUser("UASHA", ASHA);
    await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email: "new.hire@acme.test", name: "New Hire" } }));
    await holdMeeting("names", { stretches: [["Asha Rao", MEETING_START, "2026-11-27T09:30:00Z"], ["Rohan's iPhone", MEETING_START, "2026-11-27T09:30:00Z"]] });

    const { todos } = await homeSummary(NOW);
    expect(todos.unmatchedNames.map((row) => row.displayName)).toEqual(["Rohan's iPhone"]);
    expect(todos.unassignedPeople.map((row) => row.name).sort()).toEqual(["Founder", "New Hire"]);
    expect(todos.notInSlack.map((row) => row.email).sort()).toEqual([BEN, CHEN, "founder@acme.test", "new.hire@acme.test", ROHAN].sort());
  });

  it("lists a name seen in several meetings once, and matching it clears every meeting", async () => {
    const iphone: [string, string, string] = ["Rohan's iPhone", MEETING_START, "2026-11-27T09:30:00Z"];
    await holdMeeting("first", { stretches: [["Asha Rao", MEETING_START, "2026-11-27T09:30:00Z"], iphone] });
    await holdMeeting("second", { stretches: [["Ben Okafor", MEETING_START, "2026-11-27T09:30:00Z"], iphone] });
    const names = (await homeSummary(new Date())).todos.unmatchedNames;
    expect(names.map((row) => [row.displayName, row.meetingCount])).toEqual([["Rohan's iPhone", 2]]);

    await participantRoute.POST(request(`/api/participants/${names[0].id}`, { method: "POST", cookie, form: { personId: String((await roster())[ROHAN].id), back: "/" } }), params(names[0].id));
    expect((await homeSummary(new Date())).todos.unmatchedNames).toEqual([]);
  });

  it("resolves an unmatched name inline and comes back Home", async () => {
    await holdMeeting("names", { stretches: [["Asha Rao", MEETING_START, "2026-11-27T09:30:00Z"], ["Rohan's iPhone", MEETING_START, "2026-11-27T09:30:00Z"]] });
    const [unmatched] = (await homeSummary(new Date())).todos.unmatchedNames;
    const response = await participantRoute.POST(request(`/api/participants/${unmatched.id}`, { method: "POST", cookie, form: { personId: String((await roster())[ROHAN].id), back: "/" } }), params(unmatched.id));

    expect(location(response)).toBe("/?saved=1");
    expect((await homeSummary(new Date())).todos.unmatchedNames).toEqual([]);
  });

  it("assigns a band inline", async () => {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email: "new.hire@acme.test", name: "New Hire" } }));
    const id = (await roster())["new.hire@acme.test"].id;
    const response = await personBand.POST(request(`/api/people/${id}/band`, { method: "POST", cookie, form: { rateBandId: String(await bandId("Engineer")), back: "/" } }), params(id));

    expect(location(response)).toBe("/?saved=1");
    expect((await roster())["new.hire@acme.test"].estimated).toBe(false);
    expect((await homeSummary(NOW)).todos.unassignedPeople.map((row) => row.name)).not.toContain("New Hire");
  });

  it("links someone to Slack inline by the email on their Slack profile", async () => {
    fakes.slack.addUser("UASHA", ASHA);
    fakes.slack.addUser("UBEN", "ben.personal@gmail.test");
    await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));
    const ben = (await roster())[BEN].id;

    const wrong = await personSlack.POST(request(`/api/people/${ben}/slack`, { method: "POST", cookie, form: { slackEmail: "nobody@gmail.test", back: "/" } }), params(ben));
    expect(location(wrong)).toBe(`/?error=${encodeURIComponent("slack: no Slack account uses nobody@gmail.test").replaceAll("%20", "+")}`);

    const right = await personSlack.POST(request(`/api/people/${ben}/slack`, { method: "POST", cookie, form: { slackEmail: "Ben.Personal@gmail.test", back: "/" } }), params(ben));
    expect(location(right)).toBe("/?saved=1");
    expect((await roster())[BEN].slackLinked).toBe(true);

    // The hourly Slack sync keeps the link instead of undoing it.
    await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));
    expect((await roster())[BEN].slackLinked).toBe(true);
  });

  it("refuses all of it without a founder session", async () => {
    expect((await personBand.POST(request("/api/people/1/band", { method: "POST", form: { rateBandId: "1" } }), params(1))).status).toBe(401);
    expect((await personSlack.POST(request("/api/people/1/slack", { method: "POST", form: { slackEmail: "a@b.test" } }), params(1))).status).toBe(401);
    expect((await meetingRecompute.POST(request("/api/meetings/1/recompute", { method: "POST", form: { confirm: "yes" } }), params(1))).status).toBe(401);
  });
});

describe("recompute", () => {
  beforeEach(async () => {
    // Two one-off meetings that already happened, plus a weekly series with four past Tuesdays.
    for (const [id, startsAt] of [["alpha", "2026-11-23T10:00:00Z"], ["beta", "2026-11-24T14:00:00Z"]]) {
      fakes.calendar.addEvent(calendarEvent({ id, summary: `Meeting ${id}`, startsAt, minutes: 60, organizer: { email: ASHA }, attendees: [ASHA, BEN, CHEN].map((email) => attendee(email)) }), [ASHA]);
    }
    const series = recurringSeries({ id: "weekly", summary: "Weekly sync", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: datesEndingOn("2026-11-24", 4), time: "09:00:00Z", attendeesOn: () => [ASHA, BEN].map((email) => attendee(email)) });
    const other = recurringSeries({ id: "retro", summary: "Retro", rrule: "FREQ=WEEKLY;BYDAY=MO", dates: datesEndingOn("2026-11-23", 3), time: "15:00:00Z", attendeesOn: () => [ASHA, BEN].map((email) => attendee(email)) });
    for (const { instances, master } of [series, other]) {
      for (const instance of instances) fakes.calendar.addEvent(instance, [ASHA]);
      fakes.calendar.masters.set(master.id, master);
    }
    ({ cookie } = await setUpRecordedMeetings());
  });

  it("leaves past costs alone when a band changes and nothing is recomputed", async () => {
    await raiseEngineerRate();
    await runCron(NOW);
    expect((await costOf("Meeting alpha")).costScheduled).toBe(480);
    expect((await costOf("Meeting beta")).costScheduled).toBe(480);
  });

  it("re-prices one meeting at the new band rate and leaves the others untouched", async () => {
    await raiseEngineerRate();
    const alpha = await costOf("Meeting alpha");
    const response = await meetingRecompute.POST(request(`/api/meetings/${alpha.id}/recompute`, { method: "POST", cookie, form: { confirm: "yes" } }), params(alpha.id));
    expect(location(response)).toBe(`/meetings/${alpha.id}?saved=1`);

    const after = await costOf("Meeting alpha");
    expect(after.costScheduled).toBe(150 + 150 + 240);
    expect(after.attendees.find((line) => line.email === BEN)).toMatchObject({ rateSnapshot: 150, costScheduled: 150 });
    expect((await costOf("Meeting beta")).costScheduled).toBe(480);
    expect((await costOf("Weekly sync")).costScheduled).toBe(240);
  });

  it("re-prices a recorded meeting's actual cost from the attendance it already has", async () => {
    const { meetingId } = await holdMeeting("recorded", { stretches: [["Asha Rao", MEETING_START, "2026-11-27T09:20:00Z"], ["Ben Okafor", MEETING_START, "2026-11-27T09:30:00Z"]] });
    expect((await meetingDetailFor(cookie, meetingId)).costActual).toBe(40 + 60);
    await raiseEngineerRate();
    await meetingRecompute.POST(request(`/api/meetings/${meetingId}/recompute`, { method: "POST", cookie, form: { confirm: "yes" } }), params(meetingId));

    const detail = await meetingDetailFor(cookie, meetingId);
    expect(detail.costActual).toBe(50 + 75); // 20 and 30 minutes at $150
    expect(detail.observed).toBe(true);
  });

  it("re-prices only the series' own meetings", async () => {
    await raiseEngineerRate();
    const response = await seriesRecompute.POST(request("/api/series/weekly/recompute", { method: "POST", cookie, form: { confirm: "yes" } }), params("weekly"));
    expect(location(response)).toBe("/series/weekly?saved=1");

    const weekly = (await listMeetings({ includeUnpriced: true })).filter((row) => row.title === "Weekly sync");
    expect(weekly.length).toBe(4);
    for (const row of weekly) expect(row.costScheduled).toBe(300);
    expect((await costOf("Meeting alpha")).costScheduled).toBe(480);
    expect((await costOf("Meeting beta")).costScheduled).toBe(480);
    for (const row of (await listMeetings({ includeUnpriced: true })).filter((entry) => entry.title === "Retro")) expect(row.costScheduled).toBe(240);
  });

  it("asks for confirmation before rewriting anything", async () => {
    await raiseEngineerRate();
    const alpha = await costOf("Meeting alpha");
    const response = await meetingRecompute.POST(request(`/api/meetings/${alpha.id}/recompute`, { method: "POST", cookie, form: {} }), params(alpha.id));
    expect(location(response)).toMatch(/error=recompute/);
    expect((await costOf("Meeting alpha")).costScheduled).toBe(480);
    expect((await seriesRecompute.POST(request("/api/series/weekly/recompute", { method: "POST", cookie, form: {} }), params("weekly"))).headers.get("location")).toMatch(/error=recompute/);
  });
});
