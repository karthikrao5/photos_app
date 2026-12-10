ALTER TABLE "items" ADD COLUMN "analysis_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "analysis_categories" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "items_analysis_trgm_idx" ON "items" USING gin ("library_id","analysis_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "items_analysis_categories_idx" ON "items" USING gin ("library_id","analysis_categories");