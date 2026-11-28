import { describe, expect, it } from "vitest";
import { scrubCapture, shiftTimestamps } from "@/lib/fixture-scrub";

const participant = (id: number, name: string, email: string | null = null) => ({ id, name, is_host: false, platform: "desktop", email });
const word = (text: string, seconds: number) => ({ text, start_timestamp: { absolute: `2026-11-27T09:00:${String(seconds).padStart(2, "0")}Z`, relative: seconds }, end_timestamp: { absolute: null, relative: seconds + 1 } });

const capture = [
  { kind: "webhook" as const, body: { event: "bot.done", data: { data: { code: "done", sub_code: null, updated_at: "2026-11-27T09:31:00Z" }, bot: { id: "bot-1", metadata: { meetingId: "42" } } } } },
  {
    kind: "retrieve_bot" as const,
    body: { id: "bot-1", meeting_url: "https://meet.google.com/abc-defg-hij", bot_name: "Meet Receipt (recording)", recordings: [{ media_shortcuts: { transcript: { data: { download_url: "https://s3.example/signed?x=1" } } } }], meeting_metadata: { title: "Asha's 1:1 about her review" } },
  },
  {
    kind: "participant_events" as const,
    body: [
      { id: "e1", action: "join", participant: participant(1, "Asha Rao", "asha@acme.com"), timestamp: { absolute: "2026-11-27T09:00:00Z", relative: 0 } },
      { id: "e2", action: "join", participant: participant(2, "Rohan's iPhone"), timestamp: { absolute: "2026-11-27T09:01:00Z", relative: 60 } },
      { id: "e3", action: "join", participant: participant(3, "Meet Receipt (recording)"), timestamp: { absolute: "2026-11-27T08:59:00Z", relative: -60 } },
    ],
  },
  { kind: "transcript" as const, body: [{ participant: participant(1, "Asha Rao", "asha@acme.com"), words: [word("Rohan's", 5), word("salary", 6), word("is", 7)] }] },
  { kind: "speaker_timeline" as const, body: [{ participant: participant(2, "Rohan's iPhone"), start_timestamp: { absolute: "2026-11-27T09:00:10Z", relative: 10 }, end_timestamp: { absolute: "2026-11-27T09:00:20Z", relative: 20 } }] },
];

describe("scrubbing a capture", () => {
  const fixture = scrubCapture(capture, { keepNames: ["Meet Receipt (recording)"] });
  const text = JSON.stringify(fixture);

  it("removes names, emails, spoken words, links and titles", () => {
    for (const secret of ["Asha", "Rohan", "asha@acme.com", "salary", "meet.google.com", "s3.example", "review", "acme"]) expect(text).not.toContain(secret);
  });

  it("maps each person to the same speaker label everywhere and keeps the bot's own name", () => {
    expect(fixture.participantEvents.map((event) => (event as { participant: { name: string; email: string | null } }).participant)).toEqual([
      expect.objectContaining({ name: "Speaker A", email: "speaker-a@example.test" }),
      expect.objectContaining({ name: "Speaker B", email: null }),
      expect.objectContaining({ name: "Meet Receipt (recording)" }),
    ]);
    expect((fixture.speakerTimeline[0] as { participant: { name: string } }).participant.name).toBe("Speaker B");
    expect((fixture.transcript[0] as { participant: { name: string } }).participant.name).toBe("Speaker A");
  });

  it("keeps structure, ids, word counts and timings", () => {
    const words = (fixture.transcript[0] as { words: { text: string; start_timestamp: { relative: number } }[] }).words;
    expect(words.map((entry) => [entry.text, entry.start_timestamp.relative])).toEqual([["word", 5], ["word", 6], ["word", 7]]);
    expect(fixture.webhooks).toEqual([{ event: "bot.done", data: { data: { code: "done", sub_code: null, updated_at: "2026-11-27T09:31:00Z" }, bot: { id: "bot-1", metadata: { meetingId: "redacted" } } } }]);
    expect(fixture.source).toBe("captured");
  });

  it("refuses to return a fixture that would still contain an identity", () => {
    expect(() => scrubCapture([{ kind: "participant_events", body: [{ participant: participant(1, "Asha Rao") }] }, { kind: "webhook", body: { note: "ASHA RAO joined" } }])).toThrow(/identifying/);
  });
});

describe("shifting timestamps", () => {
  it("moves every ISO time by the same amount and leaves everything else", () => {
    expect(shiftTimestamps({ at: "2026-11-27T09:00:00Z", nested: [{ absolute: "2026-11-27T09:00:30.500Z", relative: 30.5 }], name: "2026 plan" }, 3_600_000)).toEqual({
      at: "2026-11-27T10:00:00.000Z",
      nested: [{ absolute: "2026-11-27T10:00:30.500Z", relative: 30.5 }],
      name: "2026 plan",
    });
  });
});
