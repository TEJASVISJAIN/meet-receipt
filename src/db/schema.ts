import { integer, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Single-tenant: exactly one row, id = 1. */
export const orgSettings = pgTable("org_settings", {
  id: integer("id").primaryKey().default(1),
  loadedMultiplier: numeric("loaded_multiplier", { precision: 6, scale: 3, mode: "number" }).notNull().default(1),
  alertThreshold: numeric("alert_threshold", { precision: 12, scale: 2, mode: "number" }).notNull().default(1000),
  digestDay: text("digest_day").notNull().default("monday"),
  digestTime: text("digest_time").notNull().default("08:00"),
  timezone: text("timezone").notNull().default("UTC"),
  botName: text("bot_name").notNull().default("Meet Receipt (recording)"),
  consentText: text("consent_text").notNull(),
  founderAllowlist: text("founder_allowlist").array().notNull(),
  transcriptRetentionDays: integer("transcript_retention_days").notNull().default(30),
  digestChannel: text("digest_channel"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
