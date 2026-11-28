CREATE TABLE "meeting_participant" (
	"id" serial PRIMARY KEY NOT NULL,
	"meeting_id" integer NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"intervals" jsonb NOT NULL,
	"person_id" integer,
	"match_status" text NOT NULL,
	"match_method" text
);
--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "processed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bot" ADD COLUMN "processing_error" text;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN "cost_actual" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN "unrecognized_participant" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting_attendee" ADD COLUMN "actual_minutes" integer;--> statement-breakpoint
ALTER TABLE "meeting_attendee" ADD COLUMN "cost_actual" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "meeting_participant" ADD CONSTRAINT "meeting_participant_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_participant" ADD CONSTRAINT "meeting_participant_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meeting_participant_meeting_idx" ON "meeting_participant" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "meeting_participant_status_idx" ON "meeting_participant" USING btree ("match_status");