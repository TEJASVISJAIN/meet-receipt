import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as people from "@/app/api/people/route";
import * as person from "@/app/api/people/[id]/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import { fakes } from "@/adapters/fakes";
import type { RecallParticipantEvent, RecallSpeakerSegment, RecallTranscriptBlock } from "@/adapters/types";
import { shiftTimestamps, type RecallFixture } from "@/lib/fixture-scrub";
import { request } from "./http";
import { signedRecallBody } from "./recall-webhook";
import { ASHA, BEN, CHEN, MEETING_START, ROHAN, ROSTER, bookMeeting, deliver, meetingDetailFor, setUpRecordedMeetings } from "./recorded-meeting";

/**
 * Replays every Recall fixture in fixtures/recall/ (real captures, scrubbed, plus the synthetic sample)
 * through the real webhook route and processing, with Recall's files served by the fake adapter.
 * Captured speakers are "Speaker A", "Speaker B"...; the roster gets those as aliases so they match.
 */
const FIXTURE_DIR = path.join(process.cwd(), "fixtures", "recall");
const fixtures = readdirSync(FIXTURE_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({ name: entry.name, fixture: JSON.parse(readFileSync(path.join(FIXTURE_DIR, entry.name, "fixture.json"), "utf8")) as RecallFixture }));

const BOT_NAME = "Meet Receipt (recording)";
const SLACK_ID: Record<string, string> = { [ASHA]: "UASHA", [BEN]: "UBEN", [CHEN]: "UCHEN", [ROHAN]: "UROHAN" };

interface WebhookBody {
  event: string;
  data: { data: { code?: string; sub_code?: string | null; updated_at?: string }; bot: { id: string; metadata?: unknown } };
}

/** When the fixture's recording started: the in_call_recording webhook, else the first participant event. */
function recordingStart(fixture: RecallFixture): number {
  const recording = (fixture.webhooks as WebhookBody[]).find((hook) => hook.event === "bot.in_call_recording")?.data.data.updated_at;
  const firstEvent = (fixture.participantEvents as RecallParticipantEvent[])[0]?.timestamp.absolute;
  return Date.parse(recording ?? firstEvent ?? MEETING_START);
}

afterEach(() => {
  vi.useRealTimers();
});

describe.each(fixtures)("Recall fixture $name", ({ fixture }) => {
  it("plays through the pipeline: status, attendance, transcript, deletion at Recall, receipts", async () => {
    const { cookie } = await setUpRecordedMeetings();
    // Captured speakers are scrubbed to "Speaker A", "Speaker B"...; give the roster those as aliases.
    const roster = await (await people.GET(request("/api/people", { cookie }))).json();
    for (const [index, [email, name]] of ROSTER.entries()) {
      const id = roster.find((row: { email: string }) => row.email === email).id;
      const response = await person.POST(
        request(`/api/people/${id}`, { method: "POST", cookie, form: { name, aliases: `Speaker ${String.fromCharCode(65 + index)}`, rateBandId: String(roster.find((row: { id: number }) => row.id === id).rateBandId), active: "on" } }),
        { params: Promise.resolve({ id: String(id) }) },
      );
      expect(response.status).toBe(303);
      fakes.slack.addUser(SLACK_ID[email], email);
    }
    await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }));

    const { meetingId, recallBotId } = await bookMeeting("fixture");
    const shifted = shiftTimestamps(fixture, Date.parse(MEETING_START) - recordingStart(fixture));
    fakes.recall.participantEvents.set(recallBotId, shifted.participantEvents as RecallParticipantEvent[]);
    fakes.recall.transcripts.set(recallBotId, { transcript: shifted.transcript as RecallTranscriptBlock[], speakerTimeline: shifted.speakerTimeline as RecallSpeakerSegment[] });

    const hooks = shifted.webhooks as WebhookBody[];
    vi.setSystemTime(new Date(Date.parse(hooks.at(-1)?.data.data.updated_at ?? MEETING_START) + 60_000));
    for (const hook of hooks) await deliver(signedRecallBody(JSON.stringify({ ...hook, data: { ...hook.data, bot: { ...hook.data.bot, id: recallBotId } } })));

    const detail = await meetingDetailFor(cookie, meetingId);
    const finished = hooks.some((hook) => hook.event === "bot.done" || hook.event === "bot.fatal");
    expect(finished).toBe(true);
    expect(fakes.recall.mediaDeleted).toEqual([recallBotId]);

    const kicked = detail.botKickedAtMinute !== null || detail.botNotAdmitted;
    if (kicked) {
      expect(detail.costActual).toBe(detail.costScheduled);
      return;
    }
    const humans = new Set((shifted.participantEvents as RecallParticipantEvent[]).map((event) => event.participant.name).filter((name) => name && name !== BOT_NAME));
    expect(new Set(detail.participants.map((row: { displayName: string }) => row.displayName))).toEqual(humans);
    const rosterAliases = ROSTER.map((_, index) => `Speaker ${String.fromCharCode(65 + index)}`);
    for (const row of detail.participants as { displayName: string; matchStatus: string }[]) {
      if (rosterAliases.includes(row.displayName)) expect(row.matchStatus).toBe("matched");
    }
    expect(detail.observed).toBe(true);
    expect(detail.costActual).toBeGreaterThan(0);

    const spokenBlocks = (shifted.transcript as RecallTranscriptBlock[]).filter((block) => block.words.length > 0).length;
    expect(detail.transcript).toMatchObject({ status: "available" });
    expect(detail.transcript.segments).toHaveLength(spokenBlocks);
    if (detail.speakingShare) {
      expect(detail.speakingShare.speakers.reduce((sum: number, speaker: { share: number }) => sum + speaker.share, 0)).toBeCloseTo(100, 5);
    }
    expect(detail.extraction.status).toBe("done");
    expect(detail.receipts.length).toBeGreaterThan(0);
  });
});
