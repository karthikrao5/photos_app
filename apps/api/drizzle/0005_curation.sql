CREATE TABLE "edit_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "edit_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"operation_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"field" text NOT NULL,
	"old" jsonb,
	"new" jsonb
);
--> statement-breakpoint
CREATE TABLE "edit_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "edit_operations_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"summary" text NOT NULL,
	"item_count" integer NOT NULL,
	"undo_of" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item_people" (
	"item_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	CONSTRAINT "item_people_item_id_person_id_pk" PRIMARY KEY("item_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "item_tags" (
	"item_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "item_tags_item_id_tag_id_pk" PRIMARY KEY("item_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "caption" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "favorite" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "rejected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_date_precision" date_precision;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_local_time" timestamp(3);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_range_end" timestamp(3);--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_date_label" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_time_zone" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_lat" double precision;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_lon" double precision;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "cur_place" text;--> statement-breakpoint
ALTER TABLE "edit_changes" ADD CONSTRAINT "edit_changes_operation_id_edit_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."edit_operations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_changes" ADD CONSTRAINT "edit_changes_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_operations" ADD CONSTRAINT "edit_operations_undo_of_edit_operations_id_fk" FOREIGN KEY ("undo_of") REFERENCES "public"."edit_operations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_people" ADD CONSTRAINT "item_people_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_people" ADD CONSTRAINT "item_people_person_id_people_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_tags" ADD CONSTRAINT "item_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "edit_changes_operation_id_index" ON "edit_changes" USING btree ("operation_id");--> statement-breakpoint
CREATE INDEX "edit_changes_item_id_field_index" ON "edit_changes" USING btree ("item_id","field");--> statement-breakpoint
CREATE UNIQUE INDEX "edit_operations_seq_index" ON "edit_operations" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "edit_operations_created_at_index" ON "edit_operations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "edit_operations_undo_of_index" ON "edit_operations" USING btree ("undo_of");--> statement-breakpoint
CREATE INDEX "item_people_person_id_index" ON "item_people" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "item_tags_tag_id_index" ON "item_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "people_name_key" ON "people" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tags_name_key" ON "tags" USING btree (lower("name"));