import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableColumns, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import * as closePollsCron from "@/app/api/cron/close-polls/route";
import * as slackUsersCron from "@/app/api/cron/slack-users/route";
import * as interactivity from "@/app/api/slack/interactivity/route";
import { fakes } from "@/adapters/fakes";
import { db } from "@/db/client";
import { pollResponse, pollVote } from "@/db/schema";
import { closeExpiredPolls } from "@/lib/poll";
import { request } from "./http";
import { AFTER_MEETING, ASHA, BEN, CHEN, ROHAN, holdMeeting, meetingDetailFor, runCron, setUpRecordedMeetings } from "./recorded-meeting";

let cookie: string;
const FOUNDER = "founder@acme.test";
const SLACK_ID: Record<string, string> = { [ASHA]: "UASHA", [BEN]: "UBEN", [CHEN]: "UCHEN", [ROHAN]: "UROHAN", [FOUNDER]: "UFOUNDER" };
const SIGNING_SECRET = "slack-signing-secret";
const HOUR = 3_600_000;

beforeEach(async () => {
  ({ cookie } = await setUpRecordedMeetings());
  process.env.SLACK_SIGNING_SECRET = SIGNING_SECRET;
  for (const [email, id] of Object.entries(SLACK_ID)) fakes.slack.addUser(id, email);
  expect((await slackUsersCron.GET(request("/api/cron/slack-users", { bearer: "cron-secret" }))).status).toBe(200);
});

afterEach(() => {
  vi.useRealTimers();
});

const transcript: [string, number, number, string][] = [["Asha Rao", 0, 60, "Let's ship it"]];

/** What Slack posts when someone clicks a poll button, signed the way Slack signs it. */
function click(email: string, meetingId: number, value: string, options: { secret?: string; ageSeconds?: number } = {}) {
  const payload = {
    type: "block_actions",
    user: { id: SLACK_ID[email] },
    actions: [{ action_id: `poll_${value}`, block_id: `poll:${meetingId}`, value }],
    response_url: `https://hooks.slack.test/actions/${email}`,
    message: {
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: "Receipt for *Review*" } },
        { type: "section", text: { type: "mrkdwn", text: "*Was this meeting worth your time?* Anonymous; results show once three people answer." } },
        { type: "actions", block_id: `poll:${meetingId}`, elements: [] },
      ],
    },
  };
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const timestamp = String(Math.floor(Date.now() / 1000) - (options.ageSeconds ?? 0));
  const signature = `v0=${createHmac("sha256", options.secret ?? SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest("hex")}`;
  return interactivity.POST(
    new NextRequest("http://localhost:3000/api/slack/interactivity", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
      body,
    }),
  );
}

const lastReply = () => fakes.slack.responses.at(-1)!;
async function counts() {
  const [responses] = await db.select({ n: sql<number>`count(*)::int` }).from(pollResponse);
  const [votes] = await db.select({ n: sql<number>`count(*)::int` }).from(pollVote);
  return { responses: responses.n, votes: votes.n };
}
async function closePolls(at: Date) {
  vi.setSystemTime(at);
  const response = await closePollsCron.GET(request("/api/cron/close-polls", { bearer: "cron-secret" }));
  expect(response.status).toBe(200);
  return response.json();
}

describe("voting", () => {
  it("records the answer, replaces the buttons and opens the poll for 24 hours", async () => {
    const { meetingId } = await holdMeeting("vote", { transcript });
    const response = await click(BEN, meetingId, "worth");

    expect(response.status).toBe(200);
    expect(await counts()).toEqual({ responses: 1, votes: 1 });
    expect(lastReply().responseUrl).toBe(`https://hooks.slack.test/actions/${BEN}`);
    expect(lastReply().message.replace_original).toBe(true);
    expect(JSON.stringify(lastReply().message.blocks)).not.toMatch(/"actions"|Was this meeting worth your time/);
    expect(lastReply().message.text).toMatch(/recorded anonymously/);
    expect((await meetingDetailFor(cookie, meetingId)).poll).toEqual({
      status: "open",
      closesAt: new Date(AFTER_MEETING.getTime() + 24 * HOUR).toISOString(),
      responses: 1,
      aggregate: null,
    });
  });

  it("records one response and one vote when someone clicks twice, even changing their answer", async () => {
    const { meetingId } = await holdMeeting("twice", { transcript });
    await click(BEN, meetingId, "worth");
    await click(BEN, meetingId, "not");

    expect(await counts()).toEqual({ responses: 1, votes: 1 });
    expect(lastReply().message.text).toMatch(/already answered/);
    const [vote] = await db.select({ value: pollVote.value }).from(pollVote);
    expect(vote.value).toBe("worth");
  });

  it("refuses people who weren't sent the poll", async () => {
    const { meetingId } = await holdMeeting("outsider", { transcript });
    await click(FOUNDER, meetingId, "not");
    expect(await counts()).toEqual({ responses: 0, votes: 0 });
    expect(lastReply().message.text).toMatch(/only for people who were in the meeting/);
  });

  it("opens no poll when the bot was removed", async () => {
    const { meetingId } = await holdMeeting("kicked", { subCode: "bot_kicked_from_call", endedAt: "2026-11-27T09:10:00Z" });
    await click(BEN, meetingId, "worth");
    expect(await counts()).toEqual({ responses: 0, votes: 0 });
    expect((await meetingDetailFor(cookie, meetingId)).poll).toBeNull();
  });

  it.each([
    ["a wrong signature", { secret: "not-the-secret" }],
    ["a replayed old request", { ageSeconds: 10 * 60 }],
  ])("rejects %s", async (_case, options) => {
    const { meetingId } = await holdMeeting("signed", { transcript });
    expect((await click(BEN, meetingId, "worth", options)).status).toBe(401);
    expect(await counts()).toEqual({ responses: 0, votes: 0 });
  });
});

describe("anonymity", () => {
  it("keeps vote rows free of anything that points to a person or a moment", async () => {
    expect(Object.keys(getTableColumns(pollVote)).sort()).toEqual(["id", "meetingId", "value"]);
    const columns = await db.execute<{ column_name: string; data_type: string }>(
      sql`select column_name, data_type from information_schema.columns where table_name = 'poll_vote' order by column_name`,
    );
    expect(columns.map((column) => `${column.column_name}:${column.data_type}`)).toEqual(["id:uuid", "meeting_id:integer", "value:text"]);
    expect(Object.keys(getTableColumns(pollResponse))).not.toContain("value");
  });

  it("hides the aggregate at two answers and shows it at three", async () => {
    const { meetingId } = await holdMeeting("aggregate", { transcript });
    await click(BEN, meetingId, "worth");
    await click(CHEN, meetingId, "not");
    expect((await meetingDetailFor(cookie, meetingId)).poll).toMatchObject({ responses: 2, aggregate: null });

    await click(ROHAN, meetingId, "worth");
    expect((await meetingDetailFor(cookie, meetingId)).poll).toMatchObject({ responses: 3, aggregate: { worth: 2, partly: 0, not: 1 } });
  });

  it("never shows founders who answered or who voted what", async () => {
    const { meetingId } = await holdMeeting("founder-view", { transcript });
    for (const email of [BEN, CHEN, ROHAN]) await click(email, meetingId, "partly");
    const detail = await meetingDetailFor(cookie, meetingId);

    expect(Object.keys(detail.poll).sort()).toEqual(["aggregate", "closesAt", "responses", "status"]);
    expect(JSON.stringify(detail.poll)).not.toMatch(/Ben|Chen|Rohan|acme\.test|respondedAt|UBEN/);
  });
});

describe("closing", () => {
  it("closes after 24 hours, refuses late clicks politely and posts the result in each receipt's thread", async () => {
    const { meetingId } = await holdMeeting("close", { transcript });
    for (const [email, value] of [[BEN, "worth"], [CHEN, "worth"], [ROHAN, "partly"]] as const) await click(email, meetingId, value);

    expect((await closePolls(new Date(AFTER_MEETING.getTime() + 23 * HOUR))).closed).toBe(0);
    const result = await closePolls(new Date(AFTER_MEETING.getTime() + 24 * HOUR));
    expect(result).toMatchObject({ closed: 1, posted: 4 });
    expect(fakes.slack.threadReplies.map((reply) => reply.message.text)).toEqual(
      Array(4).fill("The poll on *Review close* has closed. 3 people answered: 2 worth it · 1 partly · 0 not worth it."),
    );
    const receiptThreads = fakes.slack.sentDms.map((dm, index) => `D${dm.slackUserId}:${index + 1}.000100`);
    for (const reply of fakes.slack.threadReplies) expect(receiptThreads).toContain(`${reply.channel}:${reply.threadTs}`);

    await click(ASHA, meetingId, "not");
    expect(lastReply().message.text).toBe("This poll has closed. Thanks anyway.");
    expect(await counts()).toEqual({ responses: 3, votes: 3 });
    expect((await meetingDetailFor(cookie, meetingId)).poll.status).toBe("closed");
  });

  it("posts nothing when fewer than three answered, and closes only once", async () => {
    const { meetingId } = await holdMeeting("quiet", { transcript });
    await click(BEN, meetingId, "not");
    await closePolls(new Date(AFTER_MEETING.getTime() + 25 * HOUR));
    expect((await closePolls(new Date(AFTER_MEETING.getTime() + 26 * HOUR))).closed).toBe(0);
    expect(fakes.slack.threadReplies).toEqual([]);
  });

  it("posts the result once even when two closing runs overlap", async () => {
    const { meetingId } = await holdMeeting("overlap", { transcript });
    for (const email of [BEN, CHEN, ROHAN]) await click(email, meetingId, "worth");
    const at = new Date(AFTER_MEETING.getTime() + 24 * HOUR);
    vi.setSystemTime(at);
    await Promise.all([closeExpiredPolls(at), closeExpiredPolls(at)]);
    expect(fakes.slack.threadReplies).toHaveLength(4);
  });

  it("keeps the 24 hours from the first receipt when a later one goes out on retry", async () => {
    const send = fakes.slack.sendDm.bind(fakes.slack);
    let failing = true;
    fakes.slack.sendDm = async (id, message) => {
      if (failing && id === SLACK_ID[BEN]) throw new Error("ratelimited");
      return send(id, message);
    };
    const { meetingId } = await holdMeeting("retry", { transcript });
    failing = false;
    await runCron(new Date(AFTER_MEETING.getTime() + 3 * HOUR));

    expect(fakes.slack.sentDms.filter((dm) => dm.slackUserId === SLACK_ID[BEN])).toHaveLength(1);
    expect((await meetingDetailFor(cookie, meetingId)).poll.closesAt).toBe(new Date(AFTER_MEETING.getTime() + 24 * HOUR).toISOString());
  });
});
