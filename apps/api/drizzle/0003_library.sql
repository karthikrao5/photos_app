CREATE TYPE "public"."date_precision" AS ENUM('exact', 'day', 'month', 'season', 'year', 'decade');--> statement-breakpoint
CREATE TYPE "public"."derivative_kind" AS ENUM('thumb', 'preview', 'full');--> statement-breakpoint
CREATE TYPE "public"."derivative_status" AS ENUM('pending', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."file_event_kind" AS ENUM('added', 'changed', 'moved', 'missing', 'reappeared', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."file_role" AS ENUM('primary', 'duplicate');--> statement-breakpoint
CREATE TYPE "public"."image_format" AS ENUM('jpeg', 'heic', 'png');--> statement-breakpoint
CREATE TYPE "public"."scan_entry_state" AS ENUM('pending', 'hashed', 'unchanged', 'error');--> statement-breakpoint
CREATE TYPE "public"."scan_phase" AS ENUM('check', 'discover', 'hash', 'reconcile', 'done');--> statement-breakpoint
CREATE TYPE "public"."scan_status" AS ENUM('queued', 'running', 'paused', 'completed', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "derivatives" (
	"content_hash" text NOT NULL,
	"kind" "derivative_kind" NOT NULL,
	"status" "derivative_status" DEFAULT 'pending' NOT NULL,
	"width" integer,
	"height" integer,
	"bytes" integer,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "derivatives_content_hash_kind_pk" PRIMARY KEY("content_hash","kind")
);
--> statement-breakpoint
CREATE TABLE "extracted_metadata" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"taken_local" timestamp(3),
	"taken_offset_minutes" integer,
	"lat" double precision,
	"lon" double precision,
	"make" text,
	"model" text,
	"lens" text,
	"width" integer,
	"height" integer,
	"orientation" integer,
	"raw" jsonb,
	"extracted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "file_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"file_id" uuid,
	"kind" "file_event_kind" NOT NULL,
	"scan_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"role" "file_role" NOT NULL,
	"path" text NOT NULL,
	"folder_id" uuid,
	"size" bigint NOT NULL,
	"mtime_ms" bigint NOT NULL,
	"content_hash" text NOT NULL,
	"format" "image_format" NOT NULL,
	"missing_since" timestamp with time zone,
	"last_seen_scan_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "files_path_unique" UNIQUE("path")
);
--> statement-breakpoint
CREATE TABLE "folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"path" text NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"depth" integer NOT NULL,
	"last_seen_scan_id" uuid,
	CONSTRAINT "folders_path_unique" UNIQUE("path")
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"primary_file_id" uuid,
	"inbox" boolean DEFAULT true NOT NULL,
	"reviewed_at" timestamp with time zone,
	"trashed_at" timestamp with time zone,
	"trash_emptied_at" timestamp with time zone,
	"missing" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"eff_sort_at" timestamp with time zone,
	"eff_local_date" date,
	"eff_date_precision" date_precision,
	"eff_date_label" text,
	"eff_range_start" timestamp with time zone,
	"eff_range_end" timestamp with time zone,
	"eff_lat" double precision,
	"eff_lon" double precision,
	"eff_place" text
);
--> statement-breakpoint
CREATE TABLE "scan_entries" (
	"run_id" uuid NOT NULL,
	"path" text NOT NULL,
	"size" bigint NOT NULL,
	"mtime_ms" bigint NOT NULL,
	"state" "scan_entry_state" DEFAULT 'pending' NOT NULL,
	"content_hash" text,
	"format" "image_format",
	"extracted" jsonb,
	"error" text,
	"reconciled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "scan_entries_run_id_path_pk" PRIMARY KEY("run_id","path")
);
--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" "scan_status" DEFAULT 'queued' NOT NULL,
	"phase" "scan_phase" DEFAULT 'check' NOT NULL,
	"pause_requested" boolean DEFAULT false NOT NULL,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"counters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "extracted_metadata" ADD CONSTRAINT "extracted_metadata_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_events" ADD CONSTRAINT "file_events_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_events" ADD CONSTRAINT "file_events_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_folder_id_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folders" ADD CONSTRAINT "folders_parent_id_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."folders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_entries" ADD CONSTRAINT "scan_entries_run_id_scan_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."scan_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "derivatives_status_index" ON "derivatives" USING btree ("status");--> statement-breakpoint
CREATE INDEX "file_events_item_id_at_index" ON "file_events" USING btree ("item_id","at");--> statement-breakpoint
CREATE INDEX "files_content_hash_index" ON "files" USING btree ("content_hash");--> statement-breakpoint
CREATE INDEX "files_item_id_index" ON "files" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "files_folder_id_index" ON "files" USING btree ("folder_id");--> statement-breakpoint
CREATE INDEX "items_timeline_idx" ON "items" USING btree ("eff_sort_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "items"."trashed_at" is null;--> statement-breakpoint
CREATE INDEX "items_inbox_idx" ON "items" USING btree ("id") WHERE "items"."inbox" and "items"."trashed_at" is null;--> statement-breakpoint
CREATE INDEX "items_missing_index" ON "items" USING btree ("missing");--> statement-breakpoint
CREATE INDEX "scan_entries_run_id_state_index" ON "scan_entries" USING btree ("run_id","state");--> statement-breakpoint
CREATE INDEX "scan_runs_created_at_index" ON "scan_runs" USING btree ("created_at");