CREATE TABLE "bot" (
	"id" serial PRIMARY KEY NOT NULL,
	"meeting_id" integer NOT NULL,
	"recall_bot_id" text NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"meeting_url" text NOT NULL,
	"join_at" timestamp with time zone NOT NULL,
	"admitted_at" timestamp with time zone,
	"call_ended_at" timestamp with time zone,
	"end_sub_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "bot_recall_bot_id_unique" UNIQUE("recall_bot_id")
);
--> statement-breakpoint
CREATE TABLE "recall_webhook_event" (
	"id" text PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN "bot_rules_met" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN "bot_kicked_at_minute" integer;--> statement-breakpoint
ALTER TABLE "meeting" ADD COLUMN "bot_not_admitted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "series" ADD COLUMN "opted_out" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bot" ADD CONSTRAINT "bot_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bot_meeting_idx" ON "bot" USING btree ("meeting_id");