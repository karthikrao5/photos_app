CREATE TYPE "public"."library_status" AS ENUM('pending', 'approved');--> statement-breakpoint
CREATE TABLE "libraries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"status" "library_status" DEFAULT 'pending' NOT NULL,
	"created_by_account_id" uuid,
	"quota_bytes" bigint,
	"used_bytes" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "files" DROP CONSTRAINT "files_path_unique";--> statement-breakpoint
ALTER TABLE "folders" DROP CONSTRAINT "folders_path_unique";--> statement-breakpoint
DROP INDEX "edit_operations_created_at_index";--> statement-breakpoint
DROP INDEX "files_content_hash_index";--> statement-breakpoint
DROP INDEX "items_missing_index";--> statement-breakpoint
DROP INDEX "scan_runs_created_at_index";--> statement-breakpoint
DROP INDEX "items_timeline_idx";--> statement-breakpoint
DROP INDEX "items_inbox_idx";--> statement-breakpoint
DROP INDEX "items_inbox_count_idx";--> statement-breakpoint
DROP INDEX "items_trash_count_idx";--> statement-breakpoint
DROP INDEX "items_rejected_count_idx";--> statement-breakpoint
DROP INDEX "items_search_trgm_idx";--> statement-breakpoint
DROP INDEX "people_name_key";--> statement-breakpoint
DROP INDEX "tags_name_key";--> statement-breakpoint
ALTER TABLE "derivatives" DROP CONSTRAINT "derivatives_content_hash_kind_pk";--> statement-breakpoint
ALTER TABLE "settings" DROP CONSTRAINT "settings_pkey";--> statement-breakpoint
ALTER TABLE "album_items" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "album_items" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "albums" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "albums" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "derivatives" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "derivatives" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "edit_changes" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "edit_changes" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "edit_operations" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "edit_operations" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "extracted_metadata" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "extracted_metadata" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "file_events" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "file_events" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "folders" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "folders" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "invite_albums" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "invite_albums" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "invites" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "invites" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "item_people" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "item_people" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "item_tags" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "item_tags" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "people" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "people" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "scan_entries" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "scan_entries" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "scan_runs" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "library_id" uuid;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "library_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ALTER COLUMN "library_id" SET DEFAULT (current_setting('app.library_id'))::uuid;--> statement-breakpoint
ALTER TABLE "derivatives" ADD CONSTRAINT "derivatives_library_id_content_hash_kind_pk" PRIMARY KEY("library_id","content_hash","kind");--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_library_id_key_pk" PRIMARY KEY("library_id","key");--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "albums" ADD CONSTRAINT "albums_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "derivatives" ADD CONSTRAINT "derivatives_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_changes" ADD CONSTRAINT "edit_changes_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_operations" ADD CONSTRAINT "edit_operations_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_metadata" ADD CONSTRAINT "extracted_metadata_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_events" ADD CONSTRAINT "file_events_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_albums" ADD CONSTRAINT "invite_albums_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_people" ADD CONSTRAINT "item_people_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_entries" ADD CONSTRAINT "scan_entries_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "edit_operations_library_id_created_at_index" ON "edit_operations" USING btree ("library_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "files_path_key" ON "files" USING btree ("library_id","path");--> statement-breakpoint
CREATE INDEX "files_library_id_content_hash_index" ON "files" USING btree ("library_id","content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "folders_path_key" ON "folders" USING btree ("library_id","path");--> statement-breakpoint
CREATE INDEX "items_library_id_missing_index" ON "items" USING btree ("library_id","missing");--> statement-breakpoint
CREATE INDEX "scan_runs_library_id_created_at_index" ON "scan_runs" USING btree ("library_id","created_at");--> statement-breakpoint
CREATE INDEX "items_timeline_idx" ON "items" USING btree ("library_id","eff_local_date" DESC NULLS LAST,"eff_sort_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "items"."trashed_at" is null;--> statement-breakpoint
CREATE INDEX "items_inbox_idx" ON "items" USING btree ("library_id","id") WHERE "items"."inbox" and "items"."trashed_at" is null;--> statement-breakpoint
CREATE INDEX "items_inbox_count_idx" ON "items" USING btree ("library_id") WHERE "items"."inbox" and "items"."trashed_at" is null and not "items"."rejected";--> statement-breakpoint
CREATE INDEX "items_trash_count_idx" ON "items" USING btree ("library_id","trashed_at") WHERE "items"."trashed_at" is not null;--> statement-breakpoint
CREATE INDEX "items_rejected_count_idx" ON "items" USING btree ("library_id") WHERE "items"."rejected" and "items"."trashed_at" is null;--> statement-breakpoint
CREATE INDEX "items_search_trgm_idx" ON "items" USING gin ("library_id","search_text" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "people_name_key" ON "people" USING btree ("library_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tags_name_key" ON "tags" USING btree ("library_id",lower("name"));