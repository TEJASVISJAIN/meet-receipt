CREATE TABLE "speaking_share" (
	"id" serial PRIMARY KEY NOT NULL,
	"meeting_id" integer NOT NULL,
	"person_id" integer,
	"seconds" integer NOT NULL,
	"share" numeric(4, 1) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "speaking_share" ADD CONSTRAINT "speaking_share_meeting_id_meeting_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meeting"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "speaking_share" ADD CONSTRAINT "speaking_share_person_id_person_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "speaking_share_meeting_idx" ON "speaking_share" USING btree ("meeting_id");