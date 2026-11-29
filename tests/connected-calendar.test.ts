import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as calendarCron from "@/app/api/cron/calendar/route";
import * as callback from "@/app/api/auth/callback/route";
import * as connect from "@/app/api/calendar/connect/route";
import * as disconnect from "@/app/api/calendar/disconnect/route";
import * as login from "@/app/api/auth/login/route";
import * as people from "@/app/api/people/route";
import * as rateBands from "@/app/api/rate-bands/route";
import * as settings from "@/app/api/settings/route";
import { fakes } from "@/adapters/fakes";
import { db } from "@/db/client";
import { calendarConnection } from "@/db/schema";
import { homeSummary } from "@/lib/home";
import { listMeetings } from "@/lib/meetings";
import { cookieHeader, request, signIn } from "./http";
import { NOW, attendee, calendarEvent, meetLink } from "./fixtures/calendar";
import { validSettings } from "./fixtures/settings";

/**
 * CALENDAR_ACCESS=connected: no Workspace admin, no service account. A founder connects their own Google
 * Calendar (Gmail works), and "internal" means "on the roster and marked internal", not a domain.
 */
const FOUNDER = "founder.test@gmail.com";
const TESTERS = ["tester.one@gmail.com", "tester.two@gmail.com"];
const KEY = "0".repeat(63) + "1";

let cookie: string;

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  process.env.CALENDAR_ACCESS = "connected";
  process.env.TOKEN_ENCRYPTION_KEY = KEY;
  process.env.FOUNDER_EMAILS = FOUNDER;
  process.env.CRON_SECRET = "cron-secret";
  delete process.env.GOOGLE_WORKSPACE_DOMAIN;
  ({ cookie } = await signIn(FOUNDER));
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.CALENDAR_ACCESS;
  delete process.env.TOKEN_ENCRYPTION_KEY;
});

/** Plays "Connect your Google Calendar": the connect form, Google's consent (faked), and the callback. */
async function connectCalendar(as: string, sessionCookie = cookie) {
  const started = await connect.POST(request("/api/calendar/connect", { method: "POST", cookie: sessionCookie }));
  expect(started.status).toBe(303);
  const google = new URL(started.headers.get("location")!);
  const state = google.searchParams.get("state")!;
  fakes.googleSignIn.nextEmail = as;
  const finished = await callback.GET(request(`/api/auth/callback?code=fake&state=${state}`, { cookie: [sessionCookie, cookieHeader(started)].filter(Boolean).join("; ") }));
  const back = new URL(finished.headers.get("location")!);
  return { google, back: `${back.pathname}${back.search}` };
}

async function runCron(at: Date = NOW) {
  vi.setSystemTime(at);
  const response = await calendarCron.GET(request("/api/cron/calendar", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

async function addTesters() {
  await rateBands.POST(request("/api/rate-bands", { method: "POST", cookie, form: { name: "Tester", hourlyRate: "100" } }));
  const [band] = await (await rateBands.GET(request("/api/rate-bands", { cookie }))).json();
  for (const [index, email] of [FOUNDER, ...TESTERS].entries()) {
    await people.POST(request("/api/people", { method: "POST", cookie, form: { email, name: `Person ${index + 1}`, rateBandId: String(band.id), isInternal: "on" } }));
  }
}

describe("connecting a calendar", () => {
  it("asks Google for read-only calendar access that keeps working, and stores the token encrypted", async () => {
    const { google, back } = await connectCalendar(FOUNDER);
    expect(google.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/calendar.readonly");
    expect(google.searchParams.get("access_type")).toBe("offline");
    expect(back).toBe("/home?saved=1");

    const [stored] = await db.select().from(calendarConnection);
    expect(stored).toMatchObject({ calendarEmail: FOUNDER, connectedBy: FOUNDER, revokedAt: null });
    expect(stored.refreshTokenEncrypted).not.toContain("refresh-token-1");
    expect(stored.refreshTokenEncrypted).toMatch(/^v1\./);
  });

  it("reads only the connected calendar, with that calendar's own token", async () => {
    await connectCalendar(FOUNDER);
    const result = await runCron();
    expect(result.calendarsPolled).toBe(1);
    expect(fakes.calendar.calls).toEqual([expect.objectContaining({ userEmail: FOUNDER, refreshToken: "refresh-token-1" })]);
  });

  it("refuses when the calendar box was unticked, or Google gave no lasting access", async () => {
    fakes.googleSignIn.nextCalendarGranted = false;
    expect((await connectCalendar(FOUNDER)).back).toMatch(/^\/home\?error=calendar.*See\+your\+calendars/);
    fakes.googleSignIn.nextCalendarGranted = true;
    fakes.googleSignIn.nextRefreshToken = null;
    expect((await connectCalendar(FOUNDER)).back).toMatch(/^\/home\?error=calendar.*myaccount\.google\.com/);
    expect(await db.select().from(calendarConnection)).toEqual([]);
  });

  it("only lets a signed-in founder attach a calendar", async () => {
    expect((await connect.POST(request("/api/calendar/connect", { method: "POST" }))).status).toBe(401);
    const started = await connect.POST(request("/api/calendar/connect", { method: "POST", cookie }));
    const state = new URL(started.headers.get("location")!).searchParams.get("state")!;
    const finished = await callback.GET(request(`/api/auth/callback?code=fake&state=${state}`, { cookie: cookieHeader(started) }));
    expect(new URL(finished.headers.get("location")!).pathname).toBe("/login");
    expect(await db.select().from(calendarConnection)).toEqual([]);
  });

  it("treats a plain sign-in as a sign-in, even after an abandoned connect", async () => {
    const abandoned = await connect.POST(request("/api/calendar/connect", { method: "POST", cookie }));
    const started = await login.GET(request("/api/auth/login", { cookie: cookieHeader(abandoned) }));
    expect(started.headers.getSetCookie().some((line) => line.startsWith("mr_oauth_purpose=;"))).toBe(true);
  });

  it("is off with Workspace delegation", async () => {
    delete process.env.CALENDAR_ACCESS;
    const response = await connect.POST(request("/api/calendar/connect", { method: "POST", cookie }));
    expect(new URL(response.headers.get("location")!).searchParams.get("error")).toMatch(/off/);
  });

  it("forgets a calendar on disconnect", async () => {
    await connectCalendar(FOUNDER);
    const [{ id }] = await db.select({ id: calendarConnection.id }).from(calendarConnection);
    await disconnect.POST(request("/api/calendar/disconnect", { method: "POST", cookie, form: { id: String(id) } }));
    expect(await db.select().from(calendarConnection)).toEqual([]);
    expect((await runCron()).calendarsPolled).toBe(0);
  });
});

describe("meetings from a connected Gmail calendar", () => {
  beforeEach(async () => {
    await addTesters();
    await connectCalendar(FOUNDER);
  });

  it("prices meetings and books a bot when the guests are on the roster as internal", async () => {
    fakes.calendar.addEvent(
      calendarEvent({ id: "test-sync", summary: "Test sync", startsAt: "2026-11-26T10:00:00Z", minutes: 30, organizer: { email: FOUNDER }, attendees: [FOUNDER, ...TESTERS].map((email) => attendee(email)), ...meetLink("abc-defg-hij") }),
      [FOUNDER],
    );
    await runCron();
    const [meeting] = await listMeetings({ includeUnpriced: true });
    expect(meeting).toMatchObject({ title: "Test sync", costScheduled: 150, external: false });
    expect(fakes.recall.createdBots).toHaveLength(1);
  });

  it("counts someone not on the roster as an outside guest: priced for the rest, but no bot", async () => {
    fakes.calendar.addEvent(
      calendarEvent({ id: "with-guest", summary: "With a guest", startsAt: "2026-11-26T10:00:00Z", minutes: 30, organizer: { email: FOUNDER }, attendees: [FOUNDER, ...TESTERS, "stranger@gmail.com"].map((email) => attendee(email)), ...meetLink("abc-defg-hij") }),
      [FOUNDER],
    );
    await runCron();
    const [meeting] = await listMeetings({ includeUnpriced: true });
    expect(meeting).toMatchObject({ external: true, costScheduled: 150 });
    expect(fakes.recall.createdBots).toHaveLength(0);
  });

  it("doesn't add people to the roster from guest lists when there's no company domain", async () => {
    fakes.calendar.addEvent(calendarEvent({ id: "m", startsAt: "2026-11-26T10:00:00Z", organizer: { email: FOUNDER }, attendees: [FOUNDER, "someone.new@gmail.com"].map((email) => attendee(email)) }), [FOUNDER]);
    expect((await runCron()).peopleDiscovered).toBe(0);
  });

  it("flags a calendar Google stopped accepting, and picks it up again after reconnecting", async () => {
    fakes.calendar.revokedTokens.add("refresh-token-1");
    const result = await runCron();
    expect(result.errors).toEqual([expect.objectContaining({ email: FOUNDER, message: expect.stringMatching(/reconnect/) })]);
    expect((await homeSummary(NOW)).calendars).toEqual([expect.objectContaining({ calendarEmail: FOUNDER, revokedAt: NOW.toISOString() })]);
    // Until reconnected it isn't even tried: no repeated failures every 15 minutes.
    expect(await runCron(new Date(NOW.getTime() + 15 * 60_000))).toMatchObject({ calendarsPolled: 0, errors: [] });

    fakes.googleSignIn.nextRefreshToken = "refresh-token-2";
    await connectCalendar(FOUNDER);
    expect((await homeSummary(NOW)).calendars?.[0].revokedAt).toBeNull();
    expect((await runCron(new Date(NOW.getTime() + 30 * 60_000))).calendarsPolled).toBe(1);
  });

  it("books a bot for a two-person meeting once Settings lowers the minimum to 2", async () => {
    const pair = calendarEvent({ id: "pair", summary: "Pair", startsAt: "2026-11-26T10:00:00Z", minutes: 30, organizer: { email: FOUNDER }, attendees: [FOUNDER, TESTERS[0]].map((email) => attendee(email)), ...meetLink("pai-rrrr-ing") });
    fakes.calendar.addEvent(pair, [FOUNDER]);
    await runCron();
    expect(fakes.recall.createdBots).toHaveLength(0);

    expect((await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, founderAllowlist: [FOUNDER], botMinInternal: 1 } }))).status).toBe(400);
    expect((await settings.PUT(request("/api/settings", { method: "PUT", cookie, body: { ...validSettings, founderAllowlist: [FOUNDER], botMinInternal: 2 } }))).status).toBe(200);
    await runCron(new Date(NOW.getTime() + 15 * 60_000));
    expect(fakes.recall.createdBots).toHaveLength(1);
  });
});
