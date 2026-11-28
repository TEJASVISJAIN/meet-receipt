CREATE TABLE "extraction" (
	"id" serial PRIMARY KEY NOT NULL,
	"meeting_id" integer NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"summary" text,
	"decisions" jsonb,
	"action_items" jsonb,
	"open_questions" jsonb,
	"topics" jsonb,
	"model" text,
	"extracted_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "extraction_meeting_id_unique" UNIQUE("meeting_id")
);
--> statement-breakpoint
ALTER TABLE "extraction" ADD CONSTRAINT "extraction_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;