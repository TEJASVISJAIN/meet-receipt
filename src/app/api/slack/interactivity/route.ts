import { NextResponse, type NextRequest } from "next/server";
import { adapters } from "@/adapters";
import type { PollValue } from "@/db/schema";
import { recordVote, type VoteOutcome } from "@/lib/poll";
import { POLL_ACTIONS } from "@/lib/receipt-message";
import { verifySlackSignature } from "@/lib/slack-signature";

interface BlockActionsPayload {
  type: string;
  user?: { id?: string };
  actions?: { action_id?: string; block_id?: string; value?: string }[];
  response_url?: string;
  message?: { blocks?: { type: string; block_id?: string; text?: { text?: string } }[] };
}

const REPLY: Record<VoteOutcome, string> = {
  recorded: "Thanks. Your answer is recorded anonymously: Meet Receipt keeps that you answered, not what.",
  already_answered: "You've already answered this poll. Each person answers once.",
  closed: "This poll has closed. Thanks anyway.",
  not_invited: "This poll is only for people who were in the meeting.",
};
const VALUES = new Set<string>(POLL_ACTIONS.map((action) => action.value));

/** Slack interactivity: poll button clicks. Verified by Slack's request signature, then acknowledged fast. */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  if (!verifySlackSignature(request.headers, rawBody, process.env.SLACK_SIGNING_SECRET ?? "")) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }
  let payload: BlockActionsPayload;
  try {
    payload = JSON.parse(new URLSearchParams(rawBody).get("payload") ?? "");
  } catch {
    return NextResponse.json({ error: "invalid payload" }, { status: 400 });
  }

  const action = payload.actions?.[0];
  const meetingId = Number(action?.block_id?.match(/^poll:(\d+)$/)?.[1]);
  if (payload.type !== "block_actions" || !action?.value || !VALUES.has(action.value) || !Number.isInteger(meetingId) || !payload.user?.id) {
    return new NextResponse(null, { status: 200 }); // not ours: acknowledge and ignore
  }

  const outcome = await recordVote(meetingId, payload.user.id, action.value as PollValue, new Date());
  if (payload.response_url) {
    // Replace the buttons (and their question) with the outcome, keeping the rest of the receipt.
    const kept = (payload.message?.blocks ?? []).filter((block) => block.block_id !== action.block_id && !block.text?.text?.startsWith("*Was this meeting worth your time?*"));
    const blocks = [...kept, { type: "context", elements: [{ type: "mrkdwn", text: REPLY[outcome] }] }];
    await adapters().slack.respond(payload.response_url, { replace_original: true, text: REPLY[outcome], blocks });
  }
  return new NextResponse(null, { status: 200 });
}
