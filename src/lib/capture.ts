import { db } from "@/db/client";
import { recallCapture } from "@/db/schema";

type Kind = (typeof recallCapture.$inferInsert)["kind"];

export const captureEnabled = () => process.env.RECALL_CAPTURE === "1";

/**
 * Keeps a raw Recall payload for fixture capture during the shakedown. Off unless RECALL_CAPTURE=1, and
 * never allowed to break the pipeline: a failed write is ignored.
 */
export async function capturePayload(kind: Kind, recallBotId: string, body: unknown) {
  if (!captureEnabled()) return;
  try {
    await db.insert(recallCapture).values({ kind, recallBotId, body: body as object, capturedAt: new Date() });
  } catch {
    // Capture is a diagnostic; the meeting matters more.
  }
}
