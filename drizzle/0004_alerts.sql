CREATE TABLE "alert" (
	"id" serial PRIMARY KEY NOT NULL,
	"meeting_id" integer,
	"series_id" text,
	"type" text NOT NULL,
	"recipient_email" text NOT NULL,
	"slack_user_id" text NOT NULL,
	"cost" numeric(12, 2) NOT NULL,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "org_settings" ADD COLUMN "calendar_first_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alert" ADD CONSTRAINT "alert_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_lookup_idx" ON "alert" USING btree ("type","recipient_email");