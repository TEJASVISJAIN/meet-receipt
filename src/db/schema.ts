import { boolean, integer, numeric, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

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

/** A named hourly rate. Nobody's salary is stored, only the band they are priced at. */
export const rateBand = pgTable("rate_band", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  hourlyRate: numeric("hourly_rate", { precision: 10, scale: 2, mode: "number" }).notNull(),
});

export const person = pgTable("person", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  aliases: text("aliases").array().notNull().default([]),
  rateBandId: integer("rate_band_id").references(() => rateBand.id, { onDelete: "set null" }),
  active: boolean("active").notNull().default(true),
  /** Always true for Workspace-domain emails; true for contractors the founder marks internal. */
  isInternal: boolean("is_internal").notNull().default(true),
  slackUserId: text("slack_user_id"),
});
