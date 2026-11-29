CREATE TABLE "calendar_connection" (
	"id" serial PRIMARY KEY NOT NULL,
	"calendar_email" text NOT NULL,
	"connected_by" text NOT NULL,
	"refresh_token_encrypted" text NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "calendar_connection_calendar_email_unique" UNIQUE("calendar_email")
);
