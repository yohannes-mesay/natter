CREATE TABLE "note_versions" (
	"note_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"key_version" smallint NOT NULL,
	"drawings_ciphertext" "bytea",
	"drawings_key_version" smallint,
	"saved_at" timestamp with time zone NOT NULL,
	"kept_at" timestamp with time zone NOT NULL,
	CONSTRAINT "note_versions_note_id_version_pk" PRIMARY KEY("note_id","version")
);
--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "drawings_ciphertext" "bytea";--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "drawings_key_version" smallint;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "save_id" text;--> statement-breakpoint
ALTER TABLE "note_versions" ADD CONSTRAINT "note_versions_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;