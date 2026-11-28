CREATE TABLE "digest_run" (
	"id" serial PRIMARY KEY NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"destination" text NOT NULL,
	CONSTRAINT "digest_run_period_start_unique" UNIQUE("period_start")
);
