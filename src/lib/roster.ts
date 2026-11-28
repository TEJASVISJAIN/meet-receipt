import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { person, rateBand } from "@/db/schema";
import { rateFor } from "./rates";
import { getSettings } from "./settings";

export function workspaceDomain(): string | null {
  return process.env.GOOGLE_WORKSPACE_DOMAIN?.trim().toLowerCase() || null;
}

export function isWorkspaceEmail(email: string): boolean {
  const domain = workspaceDomain();
  return domain !== null && email.toLowerCase().endsWith(`@${domain}`);
}

// ---- Rate bands ----

export const rateBandInput = z.object({
  name: z.string().trim().min(1).max(60),
  hourlyRate: z.coerce.number().positive().max(10_000),
});

export function listRateBands() {
  return db.select().from(rateBand).orderBy(asc(rateBand.hourlyRate), asc(rateBand.name));
}

export async function createRateBand(input: z.output<typeof rateBandInput>) {
  await db.insert(rateBand).values(input);
}

export async function updateRateBand(id: number, input: z.output<typeof rateBandInput>) {
  await db.update(rateBand).set(input).where(eq(rateBand.id, id));
}

export async function deleteRateBand(id: number) {
  await db.delete(rateBand).where(eq(rateBand.id, id));
}

// ---- People ----

const optionalBandId = z.preprocess((value) => (value === "" || value === undefined ? null : value), z.coerce.number().int().positive().nullable());
const checkbox = z.preprocess((value) => value === "on" || value === "true" || value === true, z.boolean());

export const personInput = z.object({
  email: z.email().transform((email) => email.trim().toLowerCase()),
  name: z.string().trim().min(1).max(120),
  aliases: z
    .string()
    .optional()
    .transform((value) => (value ?? "").split(",").map((alias) => alias.trim()).filter(Boolean)),
  rateBandId: optionalBandId,
  isInternal: checkbox,
});

export const personUpdate = personInput.omit({ email: true }).extend({ active: checkbox });

export async function addPerson(input: z.output<typeof personInput>) {
  await db.insert(person).values({ ...input, isInternal: input.isInternal || isWorkspaceEmail(input.email) });
}

export async function updatePerson(id: number, input: z.output<typeof personUpdate>) {
  const [existing] = await db.select({ email: person.email }).from(person).where(eq(person.id, id));
  if (!existing) return false;
  await db
    .update(person)
    .set({ ...input, isInternal: input.isInternal || isWorkspaceEmail(existing.email) })
    .where(eq(person.id, id));
  return true;
}

export interface RosterEntry {
  id: number;
  email: string;
  name: string;
  aliases: string[];
  active: boolean;
  isInternal: boolean;
  rateBandId: number | null;
  band: string | null;
  hourlyRate: number;
  estimated: boolean;
  slackLinked: boolean;
}

export async function listRoster(): Promise<RosterEntry[]> {
  const [{ loadedMultiplier }, bands, rows] = await Promise.all([
    getSettings(),
    listRateBands(),
    db
      .select({
        id: person.id,
        email: person.email,
        name: person.name,
        aliases: person.aliases,
        active: person.active,
        isInternal: person.isInternal,
        rateBandId: person.rateBandId,
        band: rateBand.name,
        bandRate: rateBand.hourlyRate,
        slackUserId: person.slackUserId,
      })
      .from(person)
      .leftJoin(rateBand, eq(person.rateBandId, rateBand.id))
      .orderBy(asc(person.name)),
  ]);
  const allRates = bands.map((band) => band.hourlyRate);
  return rows.map(({ bandRate, slackUserId, ...row }) => ({ ...row, slackLinked: slackUserId !== null, ...rateFor(bandRate, allRates, loadedMultiplier) }));
}
