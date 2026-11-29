import { asc, eq, isNull } from "drizzle-orm";
import type { CalendarAuth } from "@/adapters/types";
import { db } from "@/db/client";
import { calendarConnection, person } from "@/db/schema";
import { isWorkspaceEmail } from "./roster";
import { decryptSecret, encryptSecret } from "./token-crypto";

/**
 * Feature flag for how calendars are read.
 * - "delegation" (default): a service account with Workspace domain-wide delegation reads every
 *   colleague's calendar. Needs a Workspace super admin.
 * - "connected": founders connect their own Google Calendar with read-only consent. Works with any
 *   Google account, Gmail included; only connected calendars are read.
 */
export type CalendarAccessMode = "delegation" | "connected";

export function calendarAccessMode(): CalendarAccessMode {
  return process.env.CALENDAR_ACCESS === "connected" ? "connected" : "delegation";
}

export interface CalendarTarget {
  personId: number;
  email: string;
  calendarSyncedAt: Date | null;
  auth: CalendarAuth;
}

/** The calendars the sync reads this run, with how to reach each. */
export async function calendarsToPoll(): Promise<CalendarTarget[]> {
  if (calendarAccessMode() === "delegation") {
    const people = (await db.select().from(person).where(eq(person.active, true))).filter((row) => isWorkspaceEmail(row.email));
    return people.map((row) => ({ personId: row.id, email: row.email, calendarSyncedAt: row.calendarSyncedAt, auth: undefined }));
  }

  const connections = await db.select().from(calendarConnection).where(isNull(calendarConnection.revokedAt)).orderBy(asc(calendarConnection.id));
  const targets: CalendarTarget[] = [];
  for (const connection of connections) {
    // Whoever connected a calendar is, by definition, part of the company.
    await db.insert(person).values({ email: connection.calendarEmail, name: nameFromEmail(connection.calendarEmail), isInternal: true }).onConflictDoNothing();
    const [owner] = await db.select().from(person).where(eq(person.email, connection.calendarEmail));
    if (!owner.active) continue;
    targets.push({ personId: owner.id, email: owner.email, calendarSyncedAt: owner.calendarSyncedAt, auth: { refreshToken: decryptSecret(connection.refreshTokenEncrypted) } });
  }
  return targets;
}

function nameFromEmail(email: string): string {
  const local = email.split("@")[0].replace(/[._-]+/g, " ").replace(/\d+/g, "").trim();
  return local ? local.replace(/\b\w/g, (letter) => letter.toUpperCase()) : email;
}

/** Saves (or replaces) a connection after consent. Reconnecting clears a revoked state and re-reads 90 days. */
export async function saveCalendarConnection(calendarEmail: string, connectedBy: string, refreshToken: string, now: Date) {
  const email = calendarEmail.toLowerCase();
  const values = { connectedBy: connectedBy.toLowerCase(), refreshTokenEncrypted: encryptSecret(refreshToken), connectedAt: now, revokedAt: null, lastError: null };
  await db.insert(calendarConnection).values({ calendarEmail: email, ...values }).onConflictDoUpdate({ target: calendarConnection.calendarEmail, set: values });
}

export async function markCalendarRevoked(calendarEmail: string, message: string, now: Date) {
  await db.update(calendarConnection).set({ revokedAt: now, lastError: message }).where(eq(calendarConnection.calendarEmail, calendarEmail));
}

export async function removeCalendarConnection(id: number): Promise<boolean> {
  const removed = await db.delete(calendarConnection).where(eq(calendarConnection.id, id)).returning({ id: calendarConnection.id });
  return removed.length > 0;
}

/** For the Home page: which calendars are connected and whether each still works. Never the token. */
export async function listCalendarConnections() {
  const rows = await db
    .select({ id: calendarConnection.id, calendarEmail: calendarConnection.calendarEmail, connectedBy: calendarConnection.connectedBy, connectedAt: calendarConnection.connectedAt, revokedAt: calendarConnection.revokedAt, lastError: calendarConnection.lastError, lastSynced: person.calendarSyncedAt })
    .from(calendarConnection)
    .leftJoin(person, eq(person.email, calendarConnection.calendarEmail))
    .orderBy(asc(calendarConnection.id));
  return rows.map((row) => ({ ...row, connectedAt: row.connectedAt.toISOString(), revokedAt: row.revokedAt?.toISOString() ?? null, lastSynced: row.lastSynced?.toISOString() ?? null }));
}
