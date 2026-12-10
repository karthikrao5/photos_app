ALTER TABLE "backup_runs" ADD COLUMN "protection_status" text;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "originals_copied" integer;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "originals_bytes" bigint;--> statement-breakpoint
ALTER TABLE "server_actions" ADD COLUMN "topic" text;--> statement-breakpoint
CREATE UNIQUE INDEX "server_actions_open_topic_key" ON "server_actions" USING btree ("topic") WHERE status = 'open' and topic is not null;