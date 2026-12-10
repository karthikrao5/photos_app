-- Row-level security (ADR-0010, D10.5). Every tenant row is visible only to a connection whose
-- app.library_id setting names its library (src/db/scope.ts). The API and worker connect as
-- photos_app, which owns no tables, so these policies always apply to it. The table owner (the
-- migration and CLI connection) is exempt, which is what backups and server commands need.
-- nullif() makes an empty or reset setting mean "no library", so nothing is visible. The setting
-- is read in a scalar subquery so Postgres evaluates it once per query, not once per row:
-- per-row evaluation (a settings lookup and a uuid parse) cost up to 40% on 100k-item searches.
ALTER TABLE "album_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "album_items" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "albums" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "albums" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "derivatives" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "derivatives" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "edit_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "edit_changes" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "edit_operations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "edit_operations" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "extracted_metadata" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "extracted_metadata" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "file_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "file_events" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "files" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "folders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "folders" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "invite_albums" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "invite_albums" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "invites" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "item_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "item_people" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "item_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "item_tags" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "items" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "people" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "scan_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "scan_entries" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "scan_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "scan_runs" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "settings" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
ALTER TABLE "tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "tags" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));--> statement-breakpoint
-- Redeeming a share code finds its invite before the library is known (ADR-0009, D9.4).
CREATE POLICY "invite_code_lookup" ON "invites" FOR SELECT USING ("code_hash" = nullif(current_setting('app.code_hash', true), ''));
