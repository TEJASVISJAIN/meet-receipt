CREATE TABLE "recall_capture" (
	"id" serial PRIMARY KEY NOT NULL,
	"recall_bot_id" text NOT NULL,
	"kind" text NOT NULL,
	"body" jsonb NOT NULL,
	"captured_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "recall_capture_bot_idx" ON "recall_capture" USING btree ("recall_bot_id");