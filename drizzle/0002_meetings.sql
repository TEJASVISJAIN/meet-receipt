CREATE TABLE "meeting" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_key" text NOT NULL,
	"ical_uid" text NOT NULL,
	"series_id" text,
	"title" text NOT NULL,
	"organizer_email" text,
	"scheduled_start" timestamp with time zone NOT NULL,
	"scheduled_end" timestamp with time zone NOT NULL,
	"meet_url" text,
	"platform" text NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"is_external" boolean DEFAULT false NOT NULL,
	"is_priced" boolean DEFAULT false NOT NULL,
	"bot_eligible" boolean DEFAULT false NOT NULL,
	"opted_out" boolean DEFAULT false NOT NULL,
	"series_opted_out" boolean DEFAULT false NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL,
	"observed" boolean DEFAULT false NOT NULL,
	"cost_scheduled" numeric(12, 2) DEFAULT 0 NOT NULL,
	"is_estimated" boolean DEFAULT false NOT NULL,
	"attendee_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meeting_event_key_unique" UNIQUE("event_key")
);
--> statement-breakpoint
CREATE TABLE "meeting_attendee" (
	"id" serial PRIMARY KEY NOT NULL,
	"meeting_id" integer NOT NULL,
	"email" text NOT NULL,
	"person_id" integer,
	"rsvp" text NOT NULL,
	"is_internal" boolean NOT NULL,
	"scheduled_minutes" integer DEFAULT 0 NOT NULL,
	"rate_snapshot" numeric(10, 2) DEFAULT 0 NOT NULL,
	"cost_scheduled" numeric(12, 2) DEFAULT 0 NOT NULL,
	"is_estimated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "meeting_attendee_unique" UNIQUE("meeting_id","email")
);
--> statement-breakpoint
ALTER TABLE "person" ADD COLUMN "calendar_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meeting_attendee" ADD CONSTRAINT "meeting_attendee_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_attendee" ADD CONSTRAINT "meeting_attendee_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meeting_start_idx" ON "meeting" USING btree ("scheduled_start");--> statement-breakpoint
CREATE INDEX "meeting_series_idx" ON "meeting" USING btree ("series_id");