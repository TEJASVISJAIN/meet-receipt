import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { recallWebhookEvent } from "@/db/schema";
import { applyBotStatus } from "@/lib/bots";
import { capturePayload } from "@/lib/capture";
import { verifyRecallSignature } from "@/lib/recall-signature";

// Extraction runs after the response (see runAfterResponse) and needs room for a model call.
export const maxDuration = 300;

interface StatusPayload {
  event?: string;
  data?: { data?: { sub_code?: string | null; updated_at?: string }; bot?: { id?: string } };
}

/** Recall bot status webhooks. Verified, then applied once per message id; anything unknown is acknowledged and ignored. */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const verified = verifyRecallSignature(request.headers, rawBody, process.env.RECALL_WEBHOOK_SECRET ?? "");
  if (!verified.ok) return NextResponse.json({ error: "invalid signature" }, { status: 401 });

  const [seen] = await db.select({ id: recallWebhookEvent.id }).from(recallWebhookEvent).where(eq(recallWebhookEvent.id, verified.messageId));
  if (seen) return NextResponse.json({ status: "duplicate" });

  let payload: StatusPayload;
  try {
    payload = JSON.parse(rawBody) as StatusPayload;
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const now = new Date();
  const recallBotId = payload.data?.bot?.id;
  if (recallBotId) await capturePayload("webhook", recallBotId, payload);
  const outcome =
    payload.event && recallBotId
      ? await applyBotStatus(
          {
            event: payload.event,
            recallBotId,
            subCode: payload.data?.data?.sub_code ?? null,
            at: payload.data?.data?.updated_at ? new Date(payload.data.data.updated_at) : now,
          },
          now,
        )
      : "ignored";
  await db.insert(recallWebhookEvent).values({ id: verified.messageId, receivedAt: now }).onConflictDoNothing();
  return NextResponse.json({ status: outcome });
}
