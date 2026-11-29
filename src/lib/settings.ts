import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { orgSettings } from "@/db/schema";

export const DEFAULT_CONSENT_TEXT =
  "Meet Receipt is transcribing this internal meeting to produce a receipt: cost, decisions, and action items. " +
  "No video is stored and transcripts are deleted after 30 days. Anyone in the call may remove this bot.";

export type OrgSettings = Omit<typeof orgSettings.$inferSelect, "id" | "updatedAt">;

/** Founders from FOUNDER_EMAILS seed the allowlist the first time settings are created. */
function bootstrapAllowlist(): string[] {
  return (process.env.FOUNDER_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

function withoutBookkeeping(row: typeof orgSettings.$inferSelect): OrgSettings {
  const settings: Partial<typeof row> = { ...row };
  delete settings.id;
  delete settings.updatedAt;
  return settings as OrgSettings;
}

export async function getSettings(): Promise<OrgSettings> {
  const [row] = await db
    .insert(orgSettings)
    .values({ id: 1, consentText: DEFAULT_CONSENT_TEXT, founderAllowlist: bootstrapAllowlist() })
    .onConflictDoUpdate({ target: orgSettings.id, set: { id: 1 } })
    .returning();
  return withoutBookkeeping(row);
}

const emailList = z
  .string()
  .transform((value) => value.split(/[\s,]+/).map((email) => email.trim().toLowerCase()).filter(Boolean))
  .pipe(z.array(z.email()).min(1, "At least one founder must stay on the allowlist"));

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const settingsInput = z.object({
  loadedMultiplier: z.coerce.number().min(1).max(5),
  alertThreshold: z.coerce.number().min(0),
  digestDay: z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]),
  digestTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM"),
  timezone: z.string().refine(isTimeZone, "Unknown timezone"),
  botName: z.string().trim().min(1).max(100),
  // Google Meet caps chat messages at 500 characters.
  consentText: z.string().trim().min(1).max(500),
  founderAllowlist: z.union([emailList, z.array(z.email()).min(1)]),
  transcriptRetentionDays: z.coerce.number().int().min(1).max(30),
  // Omitted by older clients: keeps the PRD's default of 3.
  botMinInternal: z.coerce.number().int().min(2, "A meeting needs at least 2 internal people to be priced at all").max(50).default(3),
  // Slack channel ID for the digest when there's more than one founder; blank means none.
  digestChannel: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || null)
    .pipe(z.string().regex(/^[CG][A-Z0-9]{6,}$/, "Use the channel ID (starts with C or G), from the channel's details in Slack").nullable()),
});

export async function updateSettings(input: z.output<typeof settingsInput>): Promise<OrgSettings> {
  await getSettings();
  await db.update(orgSettings).set({ ...input, updatedAt: new Date() }).where(eq(orgSettings.id, 1));
  return getSettings();
}

export async function isFounder(email: string): Promise<boolean> {
  const { founderAllowlist } = await getSettings();
  return founderAllowlist.includes(email.toLowerCase());
}
