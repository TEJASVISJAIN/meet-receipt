import { desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { alert, meeting } from "@/db/schema";

export async function listAlerts(limit = 200) {
  const rows = await db
    .select({
      id: alert.id,
      meetingId: alert.meetingId,
      meetingTitle: meeting.title,
      seriesId: alert.seriesId,
      type: alert.type,
      recipientEmail: alert.recipientEmail,
      cost: alert.cost,
      sentAt: alert.sentAt,
    })
    .from(alert)
    .leftJoin(meeting, eq(alert.meetingId, meeting.id))
    .orderBy(desc(alert.sentAt), desc(alert.id))
    .limit(limit);
  return rows.map((row) => ({ ...row, sentAt: row.sentAt.toISOString() }));
}
