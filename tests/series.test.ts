import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as seriesList from "@/app/api/series/route";
import * as seriesDetail from "@/app/api/series/[id]/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import { fakes } from "@/adapters/fakes";
import { request, signIn } from "./http";
import { NOW, attendee, calendarEvent, datesEndingOn, recurringSeries } from "./fixtures/calendar";

let cookie: string;

const ASHA = "asha@acme.test"; // Engineer, $100/hr
const BEN = "ben@acme.test"; // Engineer, $100/hr
const CHEN = "chen@acme.test"; // Lead, $200/hr
const DEV = "dev@acme.test"; // Engineer
const EVA = "eva@acme.test"; // Engineer
const core = [attendee(ASHA), attendee(BEN), attendee(CHEN)]; // $400 per hour

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  process.env.FOUNDER_EMAILS = "founder@acme.test";
  process.env.GOOGLE_WORKSPACE_DOMAIN = "acme.test";
  process.env.CRON_SECRET = "cron-secret";
  ({ cookie } = await signIn("founder@acme.test"));
  for (const [name, hourlyRate] of [["Engineer", "100"], ["Lead", "200"]]) {
    await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name, hourlyRate } }));
  }
  const bands = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  const bandId = (name: string) => String(bands.find((band: { name: string }) => band.name === name).id);
  for (const [email, band] of [[ASHA, "Engineer"], [BEN, "Engineer"], [CHEN, "Lead"], [DEV, "Engineer"], [EVA, "Engineer"]]) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name: email.split("@")[0], rateBandId: bandId(band) } }));
  }
});

afterEach(() => {
  vi.useRealTimers();
});

function addSeries(series: ReturnType<typeof recurringSeries>, withMaster = true) {
  for (const instance of series.instances) fakes.calendar.addEvent(instance, [ASHA]);
  if (withMaster) fakes.calendar.masters.set(series.master.id, series.master);
}

async function runCron() {
  const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

interface SeriesRow {
  id: string;
  title: string;
  instancesPerYear: number;
  frequencySource: "rule" | "observed";
  heldInstances: number;
  averageCost: number;
  annualRunRate: number;
  ended: boolean;
  trend: { direction: "up" | "down" | "flat" | "new"; costChange: number | null; attendeesBefore: number | null; attendeesNow: number | null };
}

async function listSeries(): Promise<SeriesRow[]> {
  const response = await seriesList.GET(request("/api/series", { cookie }));
  expect(response.status).toBe(200);
  return response.json();
}

// Tuesdays, NOW is Wednesday 2026-11-25.
const twelveTuesdays = datesEndingOn("2026-11-24", 12);

describe("recurring series", () => {
  it("annualizes a weekly series at 52 instances per year from its average cost", async () => {
    addSeries(recurringSeries({ id: "planning", summary: "Planning", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: twelveTuesdays, attendeesOn: () => core }));
    await runCron();

    expect(await listSeries()).toEqual([
      expect.objectContaining({ title: "Planning", heldInstances: 12, averageCost: 400, instancesPerYear: 52, frequencySource: "rule", annualRunRate: 20800, ended: false }),
    ]);
  });

  it("shows a month-over-month increase when two attendees join", async () => {
    addSeries(
      recurringSeries({
        id: "planning",
        summary: "Planning",
        rrule: "FREQ=WEEKLY;BYDAY=TU",
        dates: twelveTuesdays,
        attendeesOn: (date) => (date >= "2026-10-27" ? [...core, attendee(DEV), attendee(EVA)] : core),
      }),
    );
    await runCron();

    const [planning] = await listSeries();
    // Last 30 days: Oct 27 to Nov 24, five people at $600. The 30 days before: four meetings of three people at $400.
    expect(planning.trend).toEqual({ direction: "up", costChange: 0.5, attendeesBefore: 3, attendeesNow: 5 });
  });

  it.each([
    ["every weekday", "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", 260],
    ["every other week", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU", 26],
    ["daily", "FREQ=DAILY", 365],
    ["monthly", "FREQ=MONTHLY;BYDAY=1TU", 12],
    ["twice a month", "FREQ=MONTHLY;BYDAY=1TU,3TU", 24],
    ["quarterly", "FREQ=MONTHLY;INTERVAL=3", 4],
    ["yearly", "FREQ=YEARLY", 1],
  ])("reads %s (%s) from the recurrence rule as %i per year", async (_label, rrule, perYear) => {
    addSeries(recurringSeries({ id: "series", summary: "Series", rrule, dates: twelveTuesdays.slice(-2), attendeesOn: () => core }));
    await runCron();
    expect((await listSeries())[0]).toMatchObject({ instancesPerYear: perYear, frequencySource: "rule" });
  });

  it("falls back to the observed spacing when the rule cannot be read", async () => {
    addSeries(recurringSeries({ id: "orphan", summary: "Orphan", rrule: "FREQ=WEEKLY", dates: twelveTuesdays, attendeesOn: () => core }), false);
    await runCron();
    expect((await listSeries())[0]).toMatchObject({ instancesPerYear: 52, frequencySource: "observed", annualRunRate: 20800 });
  });

  it("reports an ended series with no run rate", async () => {
    addSeries(recurringSeries({ id: "q3", summary: "Q3 war room", rrule: "FREQ=WEEKLY;BYDAY=TU;UNTIL=20261110T235959Z", dates: datesEndingOn("2026-11-10", 6), attendeesOn: () => core }));
    await runCron();
    expect((await listSeries())[0]).toMatchObject({ ended: true, annualRunRate: 0 });
  });

  it("lists series by run rate, highest first, and leaves one-off meetings out", async () => {
    addSeries(recurringSeries({ id: "small", summary: "Small weekly", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: twelveTuesdays, attendeesOn: () => [attendee(ASHA), attendee(BEN)] }));
    addSeries(recurringSeries({ id: "standup", summary: "Standup", rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", minutes: 15, dates: twelveTuesdays, attendeesOn: () => core }));
    fakes.calendar.addEvent(calendarEvent({ summary: "One-off offsite", attendees: [...core, attendee(DEV)] }), [ASHA]);
    await runCron();

    // Standup: $100 x 260 = $26,000. Small weekly: $200 x 52 = $10,400.
    expect((await listSeries()).map((row) => [row.title, row.annualRunRate])).toEqual([["Standup", 26000], ["Small weekly", 10400]]);
  });

  it("re-reads a series rule at most once a day", async () => {
    addSeries(recurringSeries({ id: "planning", summary: "Planning", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: twelveTuesdays, attendeesOn: () => core }));
    await runCron();
    await runCron();
    expect(fakes.calendar.getEventCalls).toHaveLength(1);
  });

  it("lists a series' instances, newest first, on its detail", async () => {
    addSeries(recurringSeries({ id: "planning", summary: "Planning", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: twelveTuesdays.slice(-3), attendeesOn: () => core }));
    await runCron();
    const response = await seriesDetail.GET(request("/api/series/planning", { cookie }), { params: Promise.resolve({ id: "planning" }) });
    const detail = await response.json();
    expect(detail.title).toBe("Planning");
    expect(detail.instances.map((instance: { scheduledStart: string }) => instance.scheduledStart.slice(0, 10))).toEqual(["2026-11-24", "2026-11-17", "2026-11-10"]);
  });

  it("returns 404 for an unknown series and 401 without a founder session", async () => {
    expect((await seriesDetail.GET(request("/api/series/nope", { cookie }), { params: Promise.resolve({ id: "nope" }) })).status).toBe(404);
    expect((await seriesList.GET(request("/api/series"))).status).toBe(401);
  });
});

describe("meeting detail", () => {
  it("links a recurring meeting to its series and a one-off to none", async () => {
    addSeries(recurringSeries({ id: "planning", summary: "Planning", rrule: "FREQ=WEEKLY;BYDAY=TU", dates: twelveTuesdays.slice(-1), attendeesOn: () => core }));
    fakes.calendar.addEvent(calendarEvent({ summary: "One-off", attendees: core }), [ASHA]);
    await runCron();
    const { listMeetings } = await import("@/lib/meetings");
    const byTitle = Object.fromEntries((await listMeetings()).map((row) => [row.title, row.id]));
    const meetingDetail = await import("@/app/api/meetings/[id]/route");
    const detail = async (id: number) =>
      (await meetingDetail.GET(request(`/api/meetings/${id}`, { cookie }), { params: Promise.resolve({ id: String(id) }) })).json();

    expect(await detail(byTitle["Planning"])).toMatchObject({ title: "Planning", series: { id: "planning", title: "Planning", annualRunRate: 20800 } });
    expect(await detail(byTitle["One-off"])).toMatchObject({ title: "One-off", series: null });
  });
});

describe("frequency fallback for weekday series", () => {
  it("estimates a weekday series at about 260 per year when the rule cannot be read", async () => {
    const weekdays = Array.from({ length: 28 }, (_, index) => new Date(Date.parse("2026-10-26T00:00:00Z") + index * 86_400_000))
      .filter((date) => date.getUTCDay() >= 1 && date.getUTCDay() <= 5)
      .map((date) => date.toISOString().slice(0, 10));
    addSeries(recurringSeries({ id: "standup", summary: "Standup", rrule: "FREQ=WEEKLY", minutes: 15, dates: weekdays, attendeesOn: () => core }), false);
    await runCron();
    const [standup] = await listSeries();
    expect(standup.frequencySource).toBe("observed");
    expect(standup.instancesPerYear).toBeGreaterThanOrEqual(250);
    expect(standup.instancesPerYear).toBeLessThanOrEqual(270);
  });
});
