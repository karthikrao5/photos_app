ALTER TABLE "album_items" DROP CONSTRAINT "album_items_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "album_items" DROP CONSTRAINT "album_items_album_id_albums_id_fk";--> statement-breakpoint
ALTER TABLE "album_items" DROP CONSTRAINT "album_items_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "edit_changes" DROP CONSTRAINT "edit_changes_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "edit_changes" DROP CONSTRAINT "edit_changes_operation_id_edit_operations_id_fk";--> statement-breakpoint
ALTER TABLE "edit_changes" DROP CONSTRAINT "edit_changes_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "extracted_metadata" DROP CONSTRAINT "extracted_metadata_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "extracted_metadata" DROP CONSTRAINT "extracted_metadata_file_id_files_id_fk";--> statement-breakpoint
ALTER TABLE "file_events" DROP CONSTRAINT "file_events_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "file_events" DROP CONSTRAINT "file_events_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "files" DROP CONSTRAINT "files_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "files" DROP CONSTRAINT "files_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "invite_albums" DROP CONSTRAINT "invite_albums_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "invite_albums" DROP CONSTRAINT "invite_albums_invite_id_invites_id_fk";--> statement-breakpoint
ALTER TABLE "invite_albums" DROP CONSTRAINT "invite_albums_album_id_albums_id_fk";--> statement-breakpoint
ALTER TABLE "item_people" DROP CONSTRAINT "item_people_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "item_people" DROP CONSTRAINT "item_people_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "item_people" DROP CONSTRAINT "item_people_person_id_people_id_fk";--> statement-breakpoint
ALTER TABLE "item_tags" DROP CONSTRAINT "item_tags_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "item_tags" DROP CONSTRAINT "item_tags_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "item_tags" DROP CONSTRAINT "item_tags_tag_id_tags_id_fk";--> statement-breakpoint
ALTER TABLE "scan_entries" DROP CONSTRAINT "scan_entries_library_id_libraries_id_fk";--> statement-breakpoint
ALTER TABLE "scan_entries" DROP CONSTRAINT "scan_entries_run_id_scan_runs_id_fk";--> statement-breakpoint
ALTER TABLE "albums" ADD CONSTRAINT "albums_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "edit_operations" ADD CONSTRAINT "edit_operations_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_library_id_id_key" UNIQUE("library_id","id");--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_album_id_fk" FOREIGN KEY ("library_id","album_id") REFERENCES "public"."albums"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "album_items" ADD CONSTRAINT "album_items_item_id_fk" FOREIGN KEY ("library_id","item_id") REFERENCES "public"."items"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_changes" ADD CONSTRAINT "edit_changes_operation_id_fk" FOREIGN KEY ("library_id","operation_id") REFERENCES "public"."edit_operations"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_changes" ADD CONSTRAINT "edit_changes_item_id_fk" FOREIGN KEY ("library_id","item_id") REFERENCES "public"."items"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extracted_metadata" ADD CONSTRAINT "extracted_metadata_file_id_fk" FOREIGN KEY ("library_id","file_id") REFERENCES "public"."files"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file_events" ADD CONSTRAINT "file_events_item_id_fk" FOREIGN KEY ("library_id","item_id") REFERENCES "public"."items"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_item_id_fk" FOREIGN KEY ("library_id","item_id") REFERENCES "public"."items"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_albums" ADD CONSTRAINT "invite_albums_invite_id_fk" FOREIGN KEY ("library_id","invite_id") REFERENCES "public"."invites"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_albums" ADD CONSTRAINT "invite_albums_album_id_fk" FOREIGN KEY ("library_id","album_id") REFERENCES "public"."albums"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_people" ADD CONSTRAINT "item_people_item_id_fk" FOREIGN KEY ("library_id","item_id") REFERENCES "public"."items"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_people" ADD CONSTRAINT "item_people_person_id_fk" FOREIGN KEY ("library_id","person_id") REFERENCES "public"."people"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_item_id_fk" FOREIGN KEY ("library_id","item_id") REFERENCES "public"."items"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_tag_id_fk" FOREIGN KEY ("library_id","tag_id") REFERENCES "public"."tags"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_entries" ADD CONSTRAINT "scan_entries_run_id_fk" FOREIGN KEY ("library_id","run_id") REFERENCES "public"."scan_runs"("library_id","id") ON DELETE cascade ON UPDATE no action;
