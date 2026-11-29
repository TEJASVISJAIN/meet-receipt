import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakes } from "@/adapters/fakes";
import { db } from "@/db/client";
import { bot } from "@/db/schema";
import { listUpcoming } from "@/lib/upcoming";
import { NOW, attendee, calendarEvent, meetLink } from "./fixtures/calendar";
import { ASHA, BEN, CHEN, ROHAN, runCron, setUpRecordedMeetings } from "./recorded-meeting";

beforeEach(async () => {
  await setUpRecordedMeetings();
  process.env.RECALL_API_KEY = "recall-key";
  process.env.RECALL_WEBHOOK_SECRET = "whsec_dGVzdA==";
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.RECALL_API_KEY;
  delete process.env.RECALL_WEBHOOK_SECRET;
});

function book(id: string, startsAt: string, people: string[], extra: Partial<Parameters<typeof calendarEvent>[0]> = {}) {
  fakes.calendar.addEvent(calendarEvent({ id, summary: id, startsAt, minutes: 30, organizer: { email: ASHA }, attendees: people.map((email) => attendee(email)), ...meetLink(`${id}-x`), ...extra }), [ASHA]);
}

describe("upcoming meetings", () => {
  it("lists the next 14 days soonest first, saying whether the bot joins and why not", async () => {
    book("booked", "2026-11-26T10:00:00Z", [ASHA, BEN, CHEN]);
    book("guest", "2026-11-26T09:00:00Z", [ASHA, BEN, CHEN, "client@outside.test"]);
    book("pair", "2026-11-27T09:00:00Z", [ASHA, BEN]);
    book("no-link", "2026-11-28T09:00:00Z", [ASHA, BEN, CHEN], { hangoutLink: undefined, conferenceData: undefined });
    book("too-soon", "2026-11-25T12:05:00Z", [ASHA, BEN, ROHAN]);
    book("past", "2026-11-24T09:00:00Z", [ASHA, BEN, CHEN]);
    book("far", "2026-12-20T09:00:00Z", [ASHA, BEN, CHEN]);
    await runCron(NOW);

    const rows = await listUpcoming(NOW);
    expect(rows.map((row) => [row.title, row.bot.kind === "no_bot" ? row.bot.reason : row.bot.kind])).toEqual([
      ["too-soon", "Starts in under 10 minutes, too late to book a bot"],
      ["guest", "Outside guest: client@outside.test. If they're a colleague, add them on People & rates as internal"],
      ["booked", "booked"],
      ["pair", "Only 2 internal people; the bot needs 3"],
      ["no-link", "No Google Meet link on the invite"],
    ]);
    expect(rows.find((row) => row.title === "booked")?.bot).toEqual({ kind: "booked", joinAt: "2026-11-26T09:59:00.000Z" });
  });

  it("says so when Recall isn't connected", async () => {
    book("eligible", "2026-11-26T10:00:00Z", [ASHA, BEN, CHEN]);
    await runCron(NOW);
    // Without a key the real adapter can't book anything; the fake can, so clear what it booked.
    await db.delete(bot);
    delete process.env.RECALL_API_KEY;
    expect((await listUpcoming(NOW))[0].bot).toMatchObject({ kind: "no_bot", reason: "Recall isn't connected yet" });
  });
});
