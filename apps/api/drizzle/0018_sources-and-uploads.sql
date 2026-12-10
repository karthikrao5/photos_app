CREATE TYPE "public"."source_kind" AS ENUM('upload', 'folder');--> statement-breakpoint
CREATE TYPE "public"."upload_kind" AS ENUM('photo', 'video');--> statement-breakpoint
CREATE TYPE "public"."upload_status" AS ENUM('pending', 'done', 'failed', 'kept');--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"kind" "source_kind" NOT NULL,
	"name" text NOT NULL,
	"root_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sources_library_id_id_key" UNIQUE("library_id","id"),
	CONSTRAINT "sources_root_path_check" CHECK (("sources"."kind" = 'folder') = ("sources"."root_path" is not null))
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"path" text NOT NULL,
	"content_hash" text NOT NULL,
	"size" bigint NOT NULL,
	"format" text NOT NULL,
	"kind" "upload_kind" NOT NULL,
	"status" "upload_status" DEFAULT 'pending' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "folders" DROP CONSTRAINT "folders_library_id_libraries_id_fk";
--> statement-breakpoint
DROP INDEX "files_path_key";--> statement-breakpoint
DROP INDEX "folders_path_key";--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "source_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "folders" ADD COLUMN "source_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_source_id_fk" FOREIGN KEY ("library_id","source_id") REFERENCES "public"."sources"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sources_one_kind_per_library" ON "sources" USING btree ("library_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "sources_root_path_key" ON "sources" USING btree ("root_path");--> statement-breakpoint
CREATE UNIQUE INDEX "uploads_path_key" ON "uploads" USING btree ("source_id","path");--> statement-breakpoint
CREATE INDEX "uploads_library_id_content_hash_index" ON "uploads" USING btree ("library_id","content_hash");--> statement-breakpoint
CREATE INDEX "uploads_library_id_status_index" ON "uploads" USING btree ("library_id","status");--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_source_id_fk" FOREIGN KEY ("library_id","source_id") REFERENCES "public"."sources"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_source_id_fk" FOREIGN KEY ("library_id","source_id") REFERENCES "public"."sources"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "folders_library_id_path_index" ON "folders" USING btree ("library_id","path");--> statement-breakpoint
CREATE UNIQUE INDEX "files_path_key" ON "files" USING btree ("source_id","path");--> statement-breakpoint
CREATE UNIQUE INDEX "folders_path_key" ON "folders" USING btree ("source_id","path");--> statement-breakpoint
-- Row-level security (ADR-0010, D10.5). Sources are created by server commands (approving a
-- library, attaching a folder), so the app role can only read its library's.
ALTER TABLE "sources" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "sources" FOR SELECT USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "uploads" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
-- Storage use (ADR-0010, D10.4): the current library's used bytes grow by p_bytes unless that
-- would pass its quota, atomically (the update locks the row). Returns false when refused.
-- The app role can't update libraries; this is the one change it may make.
CREATE FUNCTION "reserve_library_bytes"(p_bytes bigint) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  with r as (
    update libraries set used_bytes = used_bytes + p_bytes
    where id = nullif(current_setting('app.library_id', true), '')::uuid
      and status = 'approved'
      and (quota_bytes is null or used_bytes + p_bytes <= quota_bytes)
    returning 1)
  select exists (select 1 from r)
$$;
