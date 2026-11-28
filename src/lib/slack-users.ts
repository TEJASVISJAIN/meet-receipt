import { eq } from "drizzle-orm";
import { adapters } from "@/adapters";
import { db } from "@/db/client";
import { person } from "@/db/schema";

/** Links each roster person to their Slack account by email (their Slack email if set); people with no match are unlinked. */
export async function linkSlackUsers(): Promise<{ linked: number; unlinked: string[] }> {
  const users = await adapters().slack.listUsers();
  const byEmail = new Map(
    users.filter((user) => user.email && !user.deleted && !user.isBot).map((user) => [user.email!.toLowerCase(), user.id]),
  );
  const roster = await db.select({ id: person.id, email: person.email, slackEmail: person.slackEmail, active: person.active, isInternal: person.isInternal, slackUserId: person.slackUserId }).from(person);
  let linked = 0;
  const unlinked: string[] = [];
  for (const row of roster) {
    const slackUserId = byEmail.get(row.slackEmail ?? row.email) ?? null;
    if (slackUserId !== row.slackUserId) await db.update(person).set({ slackUserId }).where(eq(person.id, row.id));
    if (slackUserId) linked += 1;
    else if (row.active && row.isInternal) unlinked.push(row.email);
  }
  return { linked, unlinked };
}
