CREATE TYPE "public"."analysis_category" AS ENUM('People', 'Pets', 'Food', 'Nature', 'City', 'Travel', 'Events', 'Documents', 'Screenshots', 'Receipts', 'Art', 'Other');--> statement-breakpoint
CREATE TYPE "public"."analysis_status" AS ENUM('done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."place_guess_kind" AS ENUM('landmark', 'city', 'region', 'country');--> statement-breakpoint
CREATE TABLE "analysis_results" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"content_hash" text NOT NULL,
	"status" "analysis_status" NOT NULL,
	"model" text NOT NULL,
	"analyzed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"stale" boolean DEFAULT false NOT NULL,
	"description" text,
	"ocr_text" text,
	"categories" "analysis_category"[] DEFAULT '{}' NOT NULL,
	"place_guess" text,
	"place_guess_kind" "place_guess_kind",
	CONSTRAINT "analysis_results_library_id_content_hash_pk" PRIMARY KEY("library_id","content_hash")
);
--> statement-breakpoint
CREATE TABLE "analysis_tags" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"content_hash" text NOT NULL,
	"tag" text NOT NULL,
	"hidden_at" timestamp with time zone,
	CONSTRAINT "analysis_tags_library_id_content_hash_tag_pk" PRIMARY KEY("library_id","content_hash","tag")
);
--> statement-breakpoint
CREATE TABLE "analysis_usage" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"month" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "analysis_usage_library_id_month_pk" PRIMARY KEY("library_id","month")
);
--> statement-breakpoint
ALTER TABLE "libraries" ADD COLUMN "analysis_allowance" integer;--> statement-breakpoint
ALTER TABLE "analysis_results" ADD CONSTRAINT "analysis_results_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_tags" ADD CONSTRAINT "analysis_tags_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analysis_usage" ADD CONSTRAINT "analysis_usage_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "analysis_results_stale_idx" ON "analysis_results" USING btree ("library_id") WHERE stale;--> statement-breakpoint
-- Row-level security (ADR-0010, D10.5), as in migration rls.
ALTER TABLE "analysis_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "analysis_results" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "analysis_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "analysis_tags" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "analysis_usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "analysis_usage" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
