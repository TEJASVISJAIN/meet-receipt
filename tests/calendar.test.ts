import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as meetings from "@/app/api/meetings/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import { fakes } from "@/adapters/fakes";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { request, signIn } from "./http";
import { NOW, attendee, calendarEvent, meetLink } from "./fixtures/calendar";

let cookie: string;

const ASHA = "asha@acme.test"; // Engineer, $100/hr
const BEN = "ben@acme.test"; // Engineer, $100/hr
const CHEN = "chen@acme.test"; // Lead, $200/hr
const DEV = "dev@acme.test"; // no band: estimated at the median, $150/hr
const CUSTOMER = "buyer@customer.test";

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
  for (const [email, band] of [[ASHA, "Engineer"], [BEN, "Engineer"], [CHEN, "Lead"], [DEV, ""]]) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name: email.split("@")[0], rateBandId: band ? bandId(band) : "" } }));
  }
});

afterEach(() => {
  vi.useRealTimers();
});

async function runCron() {
  const response = await calendarCron.GET(request("/api/cron/calendar", { cookie: undefined, bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

interface MeetingRow {
  title: string;
  seriesId: string | null;
  priced: boolean;
  external: boolean;
  private: boolean;
  botEligible: boolean;
  platform: string;
  observed: boolean;
  costScheduled: number;
  attendeeCount: number;
  estimated: boolean;
  attendees: { email: string; rsvp: string; scheduledMinutes: number; rateSnapshot: number; costScheduled: number; estimated: boolean }[];
}

async function listMeetings(query = ""): Promise<MeetingRow[]> {
  const response = await meetings.GET(request(`/api/meetings${query}`, { cookie }));
  expect(response.status).toBe(200);
  return response.json();
}

async function ingest(event: GoogleCalendarEvent, calendars: string[]) {
  fakes.calendar.addEvent(event, calendars);
  await runCron();
  return (await listMeetings("?include=all")).find((meeting) => meeting.title === event.summary)!;
}

describe("classifying calendar events", () => {
  it("prices an internal 1:1 but never sends a bot", async () => {
    const meeting = await ingest(calendarEvent({ summary: "1:1", attendees: [attendee(ASHA), attendee(CHEN)], ...meetLink() }), [ASHA]);
    expect(meeting).toMatchObject({ priced: true, external: false, botEligible: false, platform: "meet", costScheduled: 300 });
  });

  it("makes a three-person internal Meet call bot-eligible", async () => {
    const meeting = await ingest(calendarEvent({ summary: "Planning", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN)], ...meetLink() }), [ASHA]);
    expect(meeting).toMatchObject({ priced: true, external: false, botEligible: true, platform: "meet", attendeeCount: 3, costScheduled: 400 });
  });

  it("marks a meeting with any outside attendee external and never bot-eligible, pricing only internal time", async () => {
    const meeting = await ingest(
      calendarEvent({ summary: "Customer call", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN), attendee(CUSTOMER)], ...meetLink() }),
      [ASHA],
    );
    expect(meeting).toMatchObject({ priced: true, external: true, botEligible: false, costScheduled: 400, attendeeCount: 3 });
  });

  it("skips the bot for a private event but still prices it", async () => {
    const meeting = await ingest(
      calendarEvent({ summary: "Comp review", visibility: "private", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN)], ...meetLink() }),
      [ASHA],
    );
    expect(meeting).toMatchObject({ priced: true, private: true, botEligible: false, costScheduled: 400 });
  });

  it("prices a Zoom meeting from the calendar without a bot", async () => {
    const meeting = await ingest(
      calendarEvent({ summary: "Zoom sync", location: "https://acme.zoom.us/j/123456789", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN)] }),
      [ASHA],
    );
    expect(meeting).toMatchObject({ priced: true, platform: "zoom", botEligible: false, costScheduled: 400 });
  });

  it("prices an in-person meeting with no location or link", async () => {
    const meeting = await ingest(calendarEvent({ summary: "Whiteboard", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN)] }), [ASHA]);
    expect(meeting).toMatchObject({ priced: true, platform: "none", botEligible: false });
  });

  it("charges nothing for a declined invitee and full duration for an accepted one", async () => {
    const meeting = await ingest(
      calendarEvent({ summary: "Review", minutes: 30, attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN, "declined")], ...meetLink() }),
      [ASHA],
    );
    const byEmail = Object.fromEntries(meeting.attendees.map((row) => [row.email, row]));
    expect(byEmail[CHEN]).toMatchObject({ rsvp: "declined", scheduledMinutes: 0, costScheduled: 0 });
    expect(byEmail[ASHA]).toMatchObject({ rsvp: "accepted", scheduledMinutes: 30, costScheduled: 50 });
    expect(meeting).toMatchObject({ costScheduled: 100, attendeeCount: 2, botEligible: false });
  });

  it("does not price an event with only one internal person", async () => {
    const meeting = await ingest(calendarEvent({ summary: "Focus time", attendees: [attendee(ASHA)] }), [ASHA]);
    expect(meeting).toMatchObject({ priced: false });
    expect((await listMeetings()).map((row) => row.title)).not.toContain("Focus time");
  });

  it("flags a meeting estimated when an attendee has no band, priced at the median", async () => {
    const meeting = await ingest(calendarEvent({ summary: "With new hire", attendees: [attendee(ASHA), attendee(DEV)] }), [ASHA]);
    const devLine = meeting.attendees.find((row) => row.email === DEV)!;
    expect(devLine).toMatchObject({ rateSnapshot: 150, costScheduled: 150, estimated: true });
    expect(meeting).toMatchObject({ estimated: true, costScheduled: 250 });
  });
});

describe("syncing calendars", () => {
  it("stores an event seen on four calendars once", async () => {
    const event = calendarEvent({ summary: "All hands", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN), attendee(DEV)] });
    fakes.calendar.addEvent(event, [ASHA, BEN, CHEN, DEV]);
    await runCron();
    expect((await listMeetings()).filter((meeting) => meeting.title === "All hands")).toHaveLength(1);
  });

  it("backfills 90 days on first sync, marks them scheduled not observed, then only re-polls recent days", async () => {
    const old = calendarEvent({ summary: "Old planning", startsAt: "2026-09-01T10:00:00Z", attendees: [attendee(ASHA), attendee(BEN)] });
    const tooOld = calendarEvent({ summary: "Ancient", startsAt: "2026-08-01T10:00:00Z", attendees: [attendee(ASHA), attendee(BEN)] });
    fakes.calendar.addEvent(old, [ASHA]);
    fakes.calendar.addEvent(tooOld, [ASHA]);

    await runCron();
    const titles = (await listMeetings()).map((meeting) => meeting.title);
    expect(titles).toContain("Old planning");
    expect(titles).not.toContain("Ancient");
    expect((await listMeetings()).every((meeting) => meeting.observed === false)).toBe(true);

    const firstCall = fakes.calendar.calls.find((call) => call.userEmail === ASHA)!;
    expect(firstCall.timeMin).toBe("2026-08-27T12:00:00.000Z");

    fakes.calendar.calls = [];
    await runCron();
    const secondCall = fakes.calendar.calls.find((call) => call.userEmail === ASHA)!;
    expect(secondCall.timeMin).toBe("2026-11-23T12:00:00.000Z");
    expect(secondCall.timeMax).toBe("2026-12-09T12:00:00.000Z");
  });

  it("is idempotent across repeated runs", async () => {
    fakes.calendar.addEvent(calendarEvent({ summary: "Standup", attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN)] }), [ASHA, BEN]);
    await runCron();
    const first = await listMeetings();
    await runCron();
    await runCron();
    expect(await listMeetings()).toEqual(first);
  });

  it("stores each occurrence of a recurring meeting separately with its series", async () => {
    for (const day of ["2026-11-17", "2026-11-24"]) {
      fakes.calendar.addEvent(
        calendarEvent({
          id: `weekly_${day.replaceAll("-", "")}`,
          iCalUID: "weekly@google.com",
          recurringEventId: "weekly",
          originalStartTime: { dateTime: `${day}T09:00:00Z` },
          startsAt: `${day}T09:00:00Z`,
          summary: "Weekly sync",
          attendees: [attendee(ASHA), attendee(BEN), attendee(CHEN)],
        }),
        [ASHA, BEN],
      );
    }
    await runCron();
    const weekly = (await listMeetings()).filter((meeting) => meeting.title === "Weekly sync");
    expect(weekly).toHaveLength(2);
    expect(weekly.every((meeting) => meeting.seriesId === "weekly")).toBe(true);
  });

  it("keeps one meeting when a one-off event is moved to another time", async () => {
    const event = calendarEvent({ id: "moved", summary: "Roadmap review", startsAt: "2026-11-27T10:00:00Z", attendees: [attendee(ASHA), attendee(BEN)] });
    fakes.calendar.addEvent(event, [ASHA]);
    await runCron();
    fakes.calendar.addEvent({ ...event, start: { dateTime: "2026-11-27T15:00:00Z" }, end: { dateTime: "2026-11-27T16:00:00Z" } }, [ASHA]);
    await runCron();
    const rows = (await listMeetings()).filter((meeting) => meeting.title === "Roadmap review");
    expect(rows).toHaveLength(1);
  });

  it("removes a meeting from the list when it is cancelled", async () => {
    const event = calendarEvent({ summary: "Offsite prep", startsAt: "2026-11-27T10:00:00Z", attendees: [attendee(ASHA), attendee(BEN)] });
    fakes.calendar.addEvent(event, [ASHA]);
    await runCron();
    fakes.calendar.addEvent({ ...event, status: "cancelled" }, [ASHA]);
    await runCron();
    expect((await listMeetings()).map((meeting) => meeting.title)).not.toContain("Offsite prep");
  });

  it("freezes a past meeting's rates but re-prices an upcoming one when a band changes", async () => {
    fakes.calendar.addEvent(calendarEvent({ summary: "Yesterday", startsAt: "2026-11-24T10:00:00Z", attendees: [attendee(ASHA), attendee(BEN)] }), [ASHA]);
    fakes.calendar.addEvent(calendarEvent({ summary: "Next week", startsAt: "2026-12-02T10:00:00Z", attendees: [attendee(ASHA), attendee(BEN)] }), [ASHA]);
    await runCron();

    const bands = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
    const engineer = bands.find((band: { name: string }) => band.name === "Engineer");
    const rateBand = await import("@/app/api/rate-bands/[id]/route");
    await rateBand.POST(
      request(`/api/rate-bands/${engineer.id}`, { method: "POST", cookie, form: { intent: "update", name: "Engineer", hourlyRate: "120" } }),
      { params: Promise.resolve({ id: String(engineer.id) }) },
    );
    await runCron();

    const byTitle = Object.fromEntries((await listMeetings()).map((meeting) => [meeting.title, meeting]));
    expect(byTitle["Yesterday"].costScheduled).toBe(200);
    expect(byTitle["Next week"].costScheduled).toBe(240);
  });

  it("adds newly seen Workspace colleagues to the roster unassigned, and polls their calendars next time", async () => {
    fakes.calendar.addEvent(calendarEvent({ summary: "Intro", attendees: [attendee(ASHA), attendee("zoe.kim@acme.test", "accepted", { displayName: "Zoe Kim" })] }), [ASHA]);
    await runCron();

    const roster = await (await people.GET(request("/api/people", { cookie }))).json();
    expect(roster.find((row: { email: string }) => row.email === "zoe.kim@acme.test")).toMatchObject({ name: "Zoe Kim", band: null, estimated: true, isInternal: true });

    fakes.calendar.calls = [];
    await runCron();
    expect(fakes.calendar.calls.map((call) => call.userEmail)).toContain("zoe.kim@acme.test");
  });

  it("keeps going when one calendar fails and retries its backfill next run", async () => {
    const failing = fakes.calendar.listEvents.bind(fakes.calendar);
    fakes.calendar.listEvents = async (email, range) => {
      if (email === BEN) throw new Error("Not Authorized to access this resource/api");
      return failing(email, range);
    };
    fakes.calendar.addEvent(calendarEvent({ summary: "Pairing", attendees: [attendee(ASHA), attendee(BEN)] }), [ASHA]);
    const result = await runCron();
    expect(result.errors).toEqual([{ email: BEN, message: "Not Authorized to access this resource/api" }]);
    expect((await listMeetings()).map((meeting) => meeting.title)).toContain("Pairing");

    fakes.calendar.listEvents = failing;
    fakes.calendar.calls = [];
    await runCron();
    expect(fakes.calendar.calls.find((call) => call.userEmail === BEN)!.timeMin).toBe("2026-08-27T12:00:00.000Z");
  });

  it("refuses the cron route without the cron secret", async () => {
    const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "wrong" }));
    expect(response.status).toBe(401);
  });
});

describe("meetings list", () => {
  beforeEach(async () => {
    fakes.calendar.addEvent(calendarEvent({ summary: "Cheap", startsAt: "2026-11-23T10:00:00Z", minutes: 15, attendees: [attendee(ASHA), attendee(BEN)] }), [ASHA]);
    fakes.calendar.addEvent(calendarEvent({ summary: "Pricey", startsAt: "2026-11-20T10:00:00Z", minutes: 120, attendees: [attendee(ASHA), attendee(CHEN), attendee(DEV)] }), [ASHA]);
    fakes.calendar.addEvent(calendarEvent({ summary: "Middle", startsAt: "2026-11-24T10:00:00Z", attendees: [attendee(BEN), attendee(CHEN)] }), [BEN]);
    await runCron();
  });

  it("sorts by cost, highest first, by default", async () => {
    expect((await listMeetings()).map((meeting) => meeting.title)).toEqual(["Pricey", "Middle", "Cheap"]);
  });

  it("sorts by date, newest first, on request", async () => {
    expect((await listMeetings("?sort=date")).map((meeting) => meeting.title)).toEqual(["Middle", "Cheap", "Pricey"]);
  });

  it("filters to meetings a person attended", async () => {
    expect((await listMeetings(`?person=${encodeURIComponent(BEN)}`)).map((meeting) => meeting.title)).toEqual(["Middle", "Cheap"]);
  });

  it("refuses without a founder session", async () => {
    expect((await meetings.GET(request("/api/meetings"))).status).toBe(401);
  });
});
