import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { person } from "@/db/schema";
import { backTo, formFields } from "@/lib/form-route";
import { requireFounder } from "@/lib/require-founder";
import { linkSlackUsers } from "@/lib/slack-users";

/** Sets the email a person uses in Slack, when it differs from their work email, and re-links right away. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const founder = await requireFounder(request);
  if (founder instanceof NextResponse) return founder;
  const id = Number((await context.params).id);
  const { slackEmail, back } = await formFields(request);
  const page = back?.startsWith("/") ? back : "/people";
  const parsed = z.email().safeParse(slackEmail?.trim().toLowerCase());
  if (!parsed.success) return backTo(request, page, { error: "slack: enter the email on their Slack profile" });
  const updated = Number.isInteger(id) ? await db.update(person).set({ slackEmail: parsed.data }).where(eq(person.id, id)).returning({ id: person.id }) : [];
  if (!updated.length) return backTo(request, page, { error: "slack: person not found" });
  try {
    await linkSlackUsers();
  } catch (error) {
    return backTo(request, page, { error: `slack: saved, but Slack couldn't be checked yet (${error instanceof Error ? error.message : String(error)})` });
  }
  const [linked] = await db.select({ slackUserId: person.slackUserId }).from(person).where(eq(person.id, id));
  return backTo(request, page, linked?.slackUserId ? {} : { error: `slack: no Slack account uses ${parsed.data}` });
}
