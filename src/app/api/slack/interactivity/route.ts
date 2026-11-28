import { NextResponse, type NextRequest } from "next/server";
import { adapters } from "@/adapters";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { orgSettings, person, type PollValue } from "@/db/schema";
import { THRESHOLD_CHOICES } from "@/lib/digest";
import { getSettings, isFounder } from "@/lib/settings";
import { recordVote, type VoteOutcome } from "@/lib/poll";
import { POLL_ACTIONS } from "@/lib/receipt-message";
import { verifySlackSignature } from "@/lib/slack-signature";

interface BlockActionsPayload {
  type: string;
  user?: { id?: string };
  actions?: { action_id?: string; block_id?: string; value?: string; selected_option?: { value?: string } }[];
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

/** The digest's threshold menu. Only founders may change it; anyone else in the channel is told so. */
async function changeThreshold(slackUserId: string, value: string | undefined): Promise<string> {
  const [clicker] = await db.select({ email: person.email }).from(person).where(eq(person.slackUserId, slackUserId));
  if (!clicker || !(await isFounder(clicker.email))) return "Only founders can change the alert threshold.";
  const threshold = Number(value);
  // The menu offers the fixed choices plus the current value; accept nothing else.
  if (!new Set([...THRESHOLD_CHOICES, (await getSettings()).alertThreshold]).has(threshold)) return "That threshold isn't one of the options.";
  await db.update(orgSettings).set({ alertThreshold: threshold, updatedAt: new Date() }).where(eq(orgSettings.id, 1));
  return `Alert threshold is now ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(threshold)} per meeting.`;
}

/** Slack interactivity: poll button clicks and the digest's threshold menu. Verified by Slack's request signature, then acknowledged fast. */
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
  if (payload.type === "block_actions" && action?.action_id === "digest_threshold" && payload.user?.id) {
    const reply = await changeThreshold(payload.user.id, action.selected_option?.value);
    if (payload.response_url) await adapters().slack.respond(payload.response_url, { replace_original: false, text: reply });
    return new NextResponse(null, { status: 200 });
  }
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
