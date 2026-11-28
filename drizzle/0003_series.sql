CREATE TABLE "series" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"recurrence" text[],
	"rule_fetched_at" timestamp with time zone,
	"rule_error" text,
	"seen_on_calendar_of" text NOT NULL
);
