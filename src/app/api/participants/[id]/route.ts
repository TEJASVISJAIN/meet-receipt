import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { meetingParticipant } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resolveParticipant } from "@/lib/attendance";
import { backTo, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";

/** Form post: personId=<roster id> to match a display name, or personId=external for an outsider. Returns to `back` or the meeting. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const { personId, back } = await formFields(request);
  const [participant] = Number.isInteger(id) ? await db.select({ meetingId: meetingParticipant.meetingId }).from(meetingParticipant).where(eq(meetingParticipant.id, id)) : [];
  const page = back?.startsWith("/") ? back : participant ? `/meetings/${participant.meetingId}` : "/meetings";
  if (!participant) return backTo(request, page, { error: "match: name not found" });

  const resolution = personId === "external" ? ("external" as const) : Number.isInteger(Number(personId)) && personId ? { personId: Number(personId) } : null;
  if (!resolution) return backTo(request, page, { error: "match: choose a person or mark as outsider" });
  return backTo(request, page, (await resolveParticipant(id, resolution)) ? {} : { error: "match: person not found" });
}
