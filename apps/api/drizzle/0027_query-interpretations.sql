CREATE TABLE "query_interpretations" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"key" text NOT NULL,
	"model" text NOT NULL,
	"query" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "query_interpretations_library_id_key_pk" PRIMARY KEY("library_id","key")
);
--> statement-breakpoint
ALTER TABLE "query_interpretations" ADD CONSTRAINT "query_interpretations_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Row-level security (ADR-0010, D10.5), as in migration rls.
ALTER TABLE "query_interpretations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "query_interpretations" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
