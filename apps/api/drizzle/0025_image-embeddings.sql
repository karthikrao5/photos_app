CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "image_embeddings" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"content_hash" text NOT NULL,
	"embedding" halfvec(512) NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "image_embeddings_library_id_content_hash_pk" PRIMARY KEY("library_id","content_hash")
);
--> statement-breakpoint
ALTER TABLE "image_embeddings" ADD CONSTRAINT "image_embeddings_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "image_embeddings_hnsw_idx" ON "image_embeddings" USING hnsw ("embedding" halfvec_cosine_ops);--> statement-breakpoint
-- Row-level security (ADR-0010, D10.5), as in migration rls.
ALTER TABLE "image_embeddings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "image_embeddings" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
