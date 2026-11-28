import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { person, rateBand } from "@/db/schema";
import { backTo, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";

/**
 * Sets just a person's rate band (the Home to-do). Meetings that haven't ended pick it up on the next
 * calendar sync; past meetings keep their frozen rate unless recomputed.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const { rateBandId, back } = await formFields(request);
  const page = back?.startsWith("/") ? back : "/people";
  const bandId = Number(rateBandId);
  const [band] = Number.isInteger(bandId) && rateBandId ? await db.select({ id: rateBand.id }).from(rateBand).where(eq(rateBand.id, bandId)) : [];
  if (!band) return backTo(request, page, { error: "band: choose a rate band" });
  const updated = Number.isInteger(id) ? await db.update(person).set({ rateBandId: band.id }).where(eq(person.id, id)).returning({ id: person.id }) : [];
  return backTo(request, page, updated.length ? {} : { error: "band: person not found" });
}
