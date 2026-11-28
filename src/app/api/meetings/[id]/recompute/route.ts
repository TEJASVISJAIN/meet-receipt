import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db/client";
import { meeting } from "@/db/schema";
import { eq } from "drizzle-orm";
import { backTo, formFields } from "@/lib/form-route";
import { recomputeMeetings } from "@/lib/recompute";
import { requireFounder } from "@/lib/require-founder";

/** Form post from the meeting page; needs confirm=yes because it rewrites this meeting's history. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const page = `/meetings/${id}`;
  const { confirm } = await formFields(request);
  const [target] = Number.isInteger(id) ? await db.select({ id: meeting.id }).from(meeting).where(eq(meeting.id, id)) : [];
  if (!target) return backTo(request, "/meetings", { error: "recompute: meeting not found" });
  if (confirm !== "yes") return backTo(request, page, { error: "recompute: tick the box to confirm it rewrites this meeting's costs" });
  await recomputeMeetings([id]);
  return backTo(request, page);
}
