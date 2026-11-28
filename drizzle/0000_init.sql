CREATE TABLE "org_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"loaded_multiplier" numeric(6, 3) DEFAULT 1 NOT NULL,
	"alert_threshold" numeric(12, 2) DEFAULT 1000 NOT NULL,
	"digest_day" text DEFAULT 'monday' NOT NULL,
	"digest_time" text DEFAULT '08:00' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"bot_name" text DEFAULT 'Meet Receipt (recording)' NOT NULL,
	"consent_text" text NOT NULL,
	"founder_allowlist" text[] NOT NULL,
	"transcript_retention_days" integer DEFAULT 30 NOT NULL,
	"digest_channel" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
