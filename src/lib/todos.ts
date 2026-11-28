import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { meeting, meetingParticipant } from "@/db/schema";
import { listRoster } from "./roster";

/** Things only a founder can fix: names from calls that matched nobody, people without a band, people not in Slack. */
export async function listTodos() {
  const [unmatched, roster] = await Promise.all([
    db
      .select({
        id: meetingParticipant.id,
        displayName: meetingParticipant.displayName,
        meetingId: meeting.id,
        meetingTitle: meeting.title,
        scheduledStart: meeting.scheduledStart,
      })
      .from(meetingParticipant)
      .innerJoin(meeting, eq(meetingParticipant.meetingId, meeting.id))
      .where(and(eq(meetingParticipant.matchStatus, "unmatched")))
      .orderBy(desc(meeting.scheduledStart)),
    listRoster(),
  ]);
  const current = roster.filter((entry) => entry.active && entry.isInternal);
  return {
    unmatchedNames: unmatched.map((row) => ({ ...row, scheduledStart: row.scheduledStart.toISOString() })),
    unassignedPeople: current.filter((entry) => entry.estimated).map(({ id, name, email }) => ({ id, name, email })),
    notInSlack: current.some((entry) => entry.slackLinked) ? current.filter((entry) => !entry.slackLinked).map(({ id, name, email }) => ({ id, name, email })) : [],
  };
}
