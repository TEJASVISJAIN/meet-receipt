/**
 * Dev only: fills the local database with a realistic 12 weeks of meetings by running the real
 * calendar sync against the fake calendar. Usage: pnpm seed:demo
 */
import { fakes, installFakeAdapters } from "@/adapters/fakes";
import { extractMeeting } from "@/lib/extraction";
import { recomputeSpeakingShare } from "@/lib/speaking-share";
import type { GoogleCalendarEvent } from "@/adapters/types";
import { syncCalendars } from "@/lib/calendar-sync";
import { and, desc, eq, isNotNull, like, lt, notLike } from "drizzle-orm";
import { db } from "@/db/client";
import { bot, extraction, meeting, person, poll, pollResponse, pollVote } from "@/db/schema";
import { processFinishedBot } from "@/lib/attendance";
import { addPerson, createRateBand, listRateBands, listRoster } from "@/lib/roster";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("Refusing to seed: DATABASE_URL is not a local database.");
  process.exit(1);
}
const domain = process.env.GOOGLE_WORKSPACE_DOMAIN;
if (!domain) {
  console.error("Set GOOGLE_WORKSPACE_DOMAIN in .env.local first.");
  process.exit(1);
}

const TEAM = [
  ["Priya Shah", "Founder"],
  ["Arjun Mehta", "Lead"],
  ["Neha Rao", "Lead"],
  ["Rohan Iyer", "Engineer"],
  ["Kavya Nair", "Engineer"],
  ["Vikram Das", "Engineer"],
  ["Meera Joshi", "Designer"],
  ["Sanjay Pillai", ""],
] as const;
const BANDS: [string, number][] = [["Engineer", 60], ["Designer", 55], ["Lead", 90], ["Founder", 150]];
const email = (name: string) => `${name.toLowerCase().replace(" ", ".")}.demo@${domain}`;
const everyone = TEAM.map(([name]) => email(name));

const DAY = 86_400_000;
const at = (date: Date, hourUtc: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hourUtc)).toISOString();

function event(id: string, summary: string, start: string, minutes: number, invitees: string[], extra: Partial<GoogleCalendarEvent> = {}): GoogleCalendarEvent {
  return {
    id,
    iCalUID: `${extra.recurringEventId ?? id}@demo`,
    status: "confirmed",
    summary,
    start: { dateTime: start },
    end: { dateTime: new Date(Date.parse(start) + minutes * 60_000).toISOString() },
    organizer: { email: invitees[0] },
    attendees: invitees.map((address) => ({ email: address, responseStatus: address === everyone[5] && invitees.length > 6 ? "declined" : "accepted" })),
    hangoutLink: `https://meet.google.com/demo-${id.slice(-6)}`,
    conferenceData: { conferenceSolution: { key: { type: "hangoutsMeet" } } },
    ...extra,
  };
}

async function main() {
  installFakeAdapters();

  const existingBands = new Set((await listRateBands()).map((band) => band.name));
  for (const [name, hourlyRate] of BANDS) if (!existingBands.has(name)) await createRateBand({ name, hourlyRate });
  const bandId = new Map((await listRateBands()).map((band) => [band.name, band.id]));
  const onRoster = new Set((await listRoster()).map((entry) => entry.email));
  for (const [name, band] of TEAM) {
    if (!onRoster.has(email(name))) await addPerson({ email: email(name), name, aliases: [], rateBandId: band ? bandId.get(band)! : null, isInternal: true });
  }

  const today = new Date();
  const events: GoogleCalendarEvent[] = [];
  for (let offset = -84; offset <= 10; offset++) {
    const day = new Date(today.getTime() + offset * DAY);
    const weekday = day.getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const key = day.toISOString().slice(0, 10).replaceAll("-", "");
    // Standup grows from 5 to 8 people halfway through the quarter.
    const standup = offset < -42 ? everyone.slice(0, 5) : everyone;
    events.push(event(`standup_${key}`, "Daily standup", at(day, 4), 15, standup, { recurringEventId: "standup", originalStartTime: { dateTime: at(day, 4) } }));
    if (weekday === 4) {
      events.push(event(`planning_${key}`, "Thursday planning review", at(day, 9), 90, everyone.slice(0, 7), { recurringEventId: "planning", originalStartTime: { dateTime: at(day, 9) } }));
    }
    if (weekday === 1) {
      events.push(event(`oneonone_${key}`, "Priya / Arjun 1:1", at(day, 6), 30, [everyone[0], everyone[1]], { recurringEventId: "oneonone", originalStartTime: { dateTime: at(day, 6) } }));
      events.push(event(`design_${key}`, "Design crit", at(day, 10), 60, [everyone[6], everyone[2], everyone[3], everyone[4]], { recurringEventId: "design", originalStartTime: { dateTime: at(day, 10) } }));
    }
    if (weekday === 3 && Math.floor(offset / 7) % 2 === 0) {
      events.push(event(`customer_${key}`, "Customer onboarding call", at(day, 11), 45, [everyone[1], everyone[3], "buyer@customer.example"]));
    }
    if (weekday === 5 && day.getUTCDate() <= 7) {
      events.push(event(`allhands_${key}`, "Monthly all-hands", at(day, 8), 60, everyone, { location: "https://acme.zoom.us/j/555", hangoutLink: undefined, conferenceData: undefined }));
    }
  }
  const rules: Record<string, string> = {
    standup: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    planning: "FREQ=WEEKLY;BYDAY=TH",
    oneonone: "FREQ=WEEKLY;BYDAY=MO",
    design: "FREQ=WEEKLY;BYDAY=MO",
  };
  for (const [seriesId, rrule] of Object.entries(rules)) {
    const first = events.find((item) => item.recurringEventId === seriesId)!;
    fakes.calendar.masters.set(seriesId, { ...first, id: seriesId, recurringEventId: undefined, originalStartTime: undefined, recurrence: [`RRULE:${rrule}`] });
  }
  for (const item of events) fakes.calendar.addEvent(item, (item.attendees ?? []).map((attendee) => attendee.email!).filter((address) => everyone.includes(address)));

  const result = await syncCalendars();
  // Only demo calendars count as synced, so real people still get their 90-day backfill later.
  await db.update(person).set({ calendarSyncedAt: null }).where(and(notLike(person.email, "%.demo@%"), isNotNull(person.calendarSyncedAt)));
  // Play back the last two planning reviews as if a bot recorded them (the same two on every re-run): an overrun, an early leaver,
  // and "Rohan's iPhone" for the founder to match.
  const recorded = await db
    .select()
    .from(meeting)
    .where(and(eq(meeting.seriesId, "planning"), lt(meeting.scheduledEnd, new Date())))
    .orderBy(desc(meeting.scheduledStart))
    .limit(2);
  for (const [index, target] of recorded.entries()) {
    const recallBotId = `demo_bot_${target.id}`;
    const start = target.scheduledStart.getTime();
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const overrun = index === 0 ? 12 : 0;
    const names = ["Priya Shah", "Arjun Mehta", "Neha Rao", "Rohan's iPhone", "Kavya Nair", "Meera Joshi"];
    fakes.recall.participantEvents.set(
      recallBotId,
      names.flatMap((name, position) => {
        const participant = { id: position + 1, name, is_host: position === 0, platform: "desktop", email: null };
        const leave = name === "Meera Joshi" ? 45 : 90 + overrun;
        return [
          { id: `j${position}`, action: "join", participant, timestamp: { absolute: at(position === 0 ? -2 : 1), relative: 0 } },
          { id: `l${position}`, action: "leave", participant, timestamp: { absolute: at(leave), relative: 0 } },
        ];
      }),
    );
    const lines: [string, number, number, string][] = [
      ["Priya Shah", 4, 30, "Okay, let's start with the pricing page. Where are we?"],
      ["Arjun Mehta", 31, 70, "Design is done. Engineering needs two more days for the checkout changes."],
      ["Rohan's iPhone", 71, 95, "I can take the analytics events if that helps."],
      ["Neha Rao", 96, 130, "Then we ship Thursday. Kavya, can you own the release notes?"],
      ["Kavya Nair", 131, 150, "Yes, I'll have a draft by Wednesday."],
      ["Priya Shah", 151, 180, "Open question: do we grandfather existing customers? Let's decide next week."],
    ];
    const participantFor = (name: string) => ({ id: names.indexOf(name) + 1, name, is_host: false, platform: "desktop", email: null });
    const stamp = (secondsIn: number) => ({ absolute: new Date(start + secondsIn * 1000).toISOString(), relative: secondsIn });
    fakes.recall.transcripts.set(recallBotId, {
      transcript: lines.map(([name, from, to, text]) => {
        const words = text.split(" ");
        return { participant: participantFor(name), words: words.map((word, i) => ({ text: word, start_timestamp: stamp(from + ((to - from) * i) / words.length), end_timestamp: stamp(from + ((to - from) * (i + 1)) / words.length) })) };
      }),
      speakerTimeline: lines.map(([name, from, to]) => ({ participant: participantFor(name), start_timestamp: stamp(from), end_timestamp: stamp(to) })),
    });
    await db
      .insert(bot)
      .values({
        meetingId: target.id,
        recallBotId,
        status: "done",
        meetingUrl: target.meetUrl ?? "https://meet.google.com/demo",
        joinAt: new Date(start - 60_000),
        admittedAt: new Date(start),
        callEndedAt: new Date(start + (90 + overrun) * 60_000),
        endSubCode: "call_ended_by_host",
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
    await processFinishedBot(recallBotId, new Date());
    await recomputeSpeakingShare(target.id); // a no-op change on a fresh seed; refreshes re-runs
    // What the model would pull out of that transcript (the fake LLM stands in for Claude here).
    fakes.llm.nextExtraction = {
      summary: "The team checked the pricing page launch. Design is finished and checkout changes need two more days, so the launch moves to Thursday. Rohan offered to take the analytics events and Kavya will draft the release notes. Whether existing customers keep their current pricing was left for next week.",
      decisions: [{ text: "Ship the pricing page on Thursday." }],
      actionItems: [
        { text: "Finish the checkout changes.", owner: "Arjun Mehta", dueDate: null },
        { text: "Add the analytics events for the pricing page.", owner: "Rohan", dueDate: null },
        { text: "Draft the release notes.", owner: "Kavya Nair", dueDate: new Date(start + 6 * 86_400_000).toISOString().slice(0, 10) },
      ],
      openQuestions: [{ text: "Do existing customers keep their current pricing?" }],
      topics: [
        { name: "Pricing page status", sharePercent: 55 },
        { name: "Launch plan and owners", sharePercent: 30 },
        { name: "Grandfathering customers", sharePercent: 15 },
      ],
    };
    // A re-run's sync may already have extracted this transcript with the generic canned output.
    await db.delete(extraction).where(eq(extraction.meetingId, target.id));
    await extractMeeting(target.id, new Date());
    // A closed poll with five answers, so the meeting page shows the aggregate.
    const opened = new Date(target.scheduledEnd.getTime() + 15 * 60_000);
    const [existingPoll] = await db.select({ id: poll.id }).from(poll).where(eq(poll.meetingId, target.id));
    if (!existingPoll) {
      await db.insert(poll).values({ meetingId: target.id, openedAt: opened, closesAt: new Date(opened.getTime() + 24 * 3_600_000), closedAt: new Date(opened.getTime() + 24 * 3_600_000) });
      const voters = (await db.select({ id: person.id }).from(person).where(like(person.email, "%.demo@%"))).slice(0, 5);
      for (const voter of voters) await db.insert(pollResponse).values({ meetingId: target.id, personId: voter.id, respondedAt: opened });
      await db.insert(pollVote).values((["worth", "worth", "partly", "worth", "not"] as const).slice(0, voters.length).map((value) => ({ meetingId: target.id, value })));
    }
  }

  console.log(`Seeded demo data: ${result.meetingsUpserted} meetings from ${result.calendarsPolled} calendars, ${recorded.length} recorded. Open /meetings.`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
