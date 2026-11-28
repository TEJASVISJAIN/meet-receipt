import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as meetingsRoute from "@/app/api/meetings/route";
import * as meetingDetail from "@/app/api/meetings/[id]/route";
import * as participantRoute from "@/app/api/participants/[id]/route";
import * as people from "@/app/api/people/route";
import * as purgeCron from "@/app/api/cron/purge-transcripts/route";
import { request, signIn } from "./http";
import { attendee } from "./fixtures/calendar";
import { transcriptFiles } from "./recall-webhook";
import { AFTER_MEETING, ASHA, BEN, CHEN, MEETING_START, ROHAN, everyoneOnTime, holdMeeting, meetingDetailFor, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;

beforeEach(async () => {
  ({ cookie } = await setUpRecordedMeetings());
});

afterEach(() => {
  vi.useRealTimers();
});

type Lines = Parameters<typeof transcriptFiles>[0];
const withIphone = [...everyoneOnTime.slice(0, 3), ["Rohan's iPhone", MEETING_START, "2026-11-27T09:30:00Z"]] as typeof everyoneOnTime;

async function shareOf(meetingId: number) {
  return (await meetingDetailFor(cookie, meetingId)).speakingShare;
}

describe("speaking share from the speaker timeline", () => {
  it("splits speech across matched people plus an unmatched bucket, summing to 100%", async () => {
    const lines: Lines = [
      ["Asha Rao", 0, 100, "pricing"],
      ["Ben Okafor", 100, 200, "checkout"],
      ["Rohan's iPhone", 200, 300, "analytics"],
    ];
    const { meetingId } = await holdMeeting("split", { transcript: lines, stretches: withIphone });
    const view = await shareOf(meetingId);

    expect(view.speakers).toEqual([
      { name: "Asha Rao", seconds: 100, share: 33.4 },
      { name: "Ben Okafor", seconds: 100, share: 33.3 },
      { name: null, seconds: 100, share: 33.3 },
    ]);
    expect(view.speakers.reduce((sum: number, speaker: { share: number }) => sum + speaker.share, 0)).toBeCloseTo(100, 5);
    expect(view.hybridRoomCaveat).toBe(false);
  });

  it("counts a person's overlapping segments once", async () => {
    const lines: Lines = [
      ["Asha Rao", 0, 60, "one"],
      ["Asha Rao", 30, 90, "two"],
      ["Chen Li", 90, 120, "three"],
    ];
    const { meetingId } = await holdMeeting("overlap", { transcript: lines });
    expect((await shareOf(meetingId)).speakers).toEqual([
      { name: "Asha Rao", seconds: 90, share: 75 },
      { name: "Chen Li", seconds: 30, share: 25 },
    ]);
  });

  it("moves a voice from unmatched to the person once the founder matches the name", async () => {
    const lines: Lines = [
      ["Asha Rao", 0, 60, "pricing"],
      ["Rohan's iPhone", 60, 120, "analytics"],
    ];
    const { meetingId } = await holdMeeting("match", { transcript: lines, stretches: withIphone });
    const detail = await meetingDetailFor(cookie, meetingId);
    const iphone = detail.participants.find((row: { displayName: string }) => row.displayName === "Rohan's iPhone");
    const rohan = (await (await people.GET(request("/api/people", { cookie }))).json()).find((row: { email: string }) => row.email === ROHAN);
    await participantRoute.POST(request(`/api/participants/${iphone.id}`, { method: "POST", cookie, form: { personId: String(rohan.id) } }), { params: Promise.resolve({ id: String(iphone.id) }) });

    expect((await shareOf(meetingId)).speakers).toEqual([
      { name: "Asha Rao", seconds: 60, share: 50 },
      { name: "Rohan Iyer", seconds: 60, share: 50 },
    ]);
  });

  it("has no speaking share when there's no transcript, such as when the bot was removed", async () => {
    const { meetingId } = await holdMeeting("kicked", { subCode: "bot_kicked_from_call", endedAt: "2026-11-27T09:10:00Z" });
    expect(await shareOf(meetingId)).toBeNull();
  });

  it("keeps the shares after the transcript is purged", async () => {
    const { meetingId } = await holdMeeting("kept", { transcript: [["Asha Rao", 0, 60, "pricing"], ["Ben Okafor", 60, 90, "checkout"]] });
    vi.setSystemTime(new Date(AFTER_MEETING.getTime() + 31 * 86_400_000));
    await purgeCron.GET(request("/api/cron/purge-transcripts", { bearer: "cron-secret" }));
    ({ cookie } = await signIn("founder@acme.test"));

    expect((await shareOf(meetingId)).speakers.map((speaker: { name: string }) => speaker.name)).toEqual(["Asha Rao", "Ben Okafor"]);
  });
});

describe("the hybrid-room caveat", () => {
  const fiveInvited = { attendees: [ASHA, BEN, CHEN, ROHAN, "founder@acme.test"].map((email) => attendee(email)) };
  const ashaDominates: Lines = [
    ["Asha Rao", 0, 850, "most of it"],
    ["Ben Okafor", 850, 1000, "a little"],
  ];

  it("shows when one name holds more than 80% in a meeting of five or more", async () => {
    const { meetingId } = await holdMeeting("hybrid", { transcript: ashaDominates, event: fiveInvited });
    expect((await shareOf(meetingId)).hybridRoomCaveat).toBe(true);
  });

  it("doesn't show at exactly 80%", async () => {
    const { meetingId } = await holdMeeting("eighty", { transcript: [["Asha Rao", 0, 800, "a lot"], ["Ben Okafor", 800, 1000, "some"]], event: fiveInvited });
    expect((await shareOf(meetingId)).hybridRoomCaveat).toBe(false);
  });

  it("doesn't show in a meeting of four", async () => {
    const { meetingId } = await holdMeeting("four", { transcript: ashaDominates });
    expect((await shareOf(meetingId)).hybridRoomCaveat).toBe(false);
  });

  it("doesn't count the unmatched bucket as a single name", async () => {
    const lines: Lines = [
      ["Rohan's iPhone", 0, 900, "mostly unmatched"],
      ["Asha Rao", 900, 1000, "a little"],
    ];
    const { meetingId } = await holdMeeting("unmatched", { transcript: lines, stretches: withIphone, event: fiveInvited });
    expect((await shareOf(meetingId)).hybridRoomCaveat).toBe(false);
  });
});

describe("who can see it", () => {
  it("is only on the founder-only meeting detail, not in the meetings list", async () => {
    const { meetingId } = await holdMeeting("visible", { transcript: [["Asha Rao", 0, 60, "pricing"]] });

    const anonymous = await meetingDetail.GET(request(`/api/meetings/${meetingId}`), { params: Promise.resolve({ id: String(meetingId) }) });
    expect(anonymous.status).toBe(401);
    const list = await (await meetingsRoute.GET(request("/api/meetings?includeUnpriced=1", { cookie }))).json();
    expect(JSON.stringify(list)).not.toMatch(/speaking/i);
  });
});
