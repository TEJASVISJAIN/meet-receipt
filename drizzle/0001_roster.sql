CREATE TABLE "person" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}' NOT NULL,
	"rate_band_id" integer,
	"active" boolean DEFAULT true NOT NULL,
	"is_internal" boolean DEFAULT true NOT NULL,
	"slack_user_id" text,
	CONSTRAINT "person_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "rate_band" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"hourly_rate" numeric(10, 2) NOT NULL,
	CONSTRAINT "rate_band_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_rate_band_id_rate_band_id_fk" FOREIGN KEY ("rate_band_id") REFERENCES "public"."rate_band"("id") ON DELETE set null ON UPDATE no action;