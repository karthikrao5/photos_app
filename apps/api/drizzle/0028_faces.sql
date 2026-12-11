CREATE TABLE "face_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"person_id" uuid,
	"hidden" boolean DEFAULT false NOT NULL,
	"centroid" vector(128) NOT NULL,
	"face_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "face_groups_library_id_id_key" UNIQUE("library_id","id")
);
--> statement-breakpoint
CREATE TABLE "face_merge_proposals" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"group_a" uuid NOT NULL,
	"group_b" uuid NOT NULL,
	"distance" real NOT NULL,
	"dismissed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "face_merge_proposals_library_id_group_a_group_b_pk" PRIMARY KEY("library_id","group_a","group_b"),
	CONSTRAINT "face_merge_proposals_order" CHECK ("face_merge_proposals"."group_a" < "face_merge_proposals"."group_b")
);
--> statement-breakpoint
CREATE TABLE "face_scans" (
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"content_hash" text NOT NULL,
	"model" text NOT NULL,
	"faces" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "face_scans_library_id_content_hash_pk" PRIMARY KEY("library_id","content_hash")
);
--> statement-breakpoint
CREATE TABLE "faces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid DEFAULT (current_setting('app.library_id'))::uuid NOT NULL,
	"content_hash" text NOT NULL,
	"x" real NOT NULL,
	"y" real NOT NULL,
	"w" real NOT NULL,
	"h" real NOT NULL,
	"score" real NOT NULL,
	"embedding" vector(128) NOT NULL,
	"group_id" uuid,
	"removed" boolean DEFAULT false NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "faces_library_id_id_key" UNIQUE("library_id","id")
);
--> statement-breakpoint
ALTER TABLE "face_groups" ADD CONSTRAINT "face_groups_person_id_fk" FOREIGN KEY ("library_id","person_id") REFERENCES "public"."people"("library_id","id") ON DELETE set null (person_id) ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "face_merge_proposals" ADD CONSTRAINT "face_merge_proposals_a_fk" FOREIGN KEY ("library_id","group_a") REFERENCES "public"."face_groups"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "face_merge_proposals" ADD CONSTRAINT "face_merge_proposals_b_fk" FOREIGN KEY ("library_id","group_b") REFERENCES "public"."face_groups"("library_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "face_scans" ADD CONSTRAINT "face_scans_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "faces" ADD CONSTRAINT "faces_group_id_fk" FOREIGN KEY ("library_id","group_id") REFERENCES "public"."face_groups"("library_id","id") ON DELETE set null (group_id) ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "face_groups_person_id_index" ON "face_groups" USING btree ("person_id");--> statement-breakpoint
CREATE INDEX "face_groups_centroid_idx" ON "face_groups" USING hnsw ("centroid" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "faces_content_hash_index" ON "faces" USING btree ("content_hash");--> statement-breakpoint
CREATE INDEX "faces_group_id_index" ON "faces" USING btree ("group_id");--> statement-breakpoint
ALTER TABLE "face_scans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "face_scans" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
--> statement-breakpoint
ALTER TABLE "face_groups" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "face_groups" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
--> statement-breakpoint
ALTER TABLE "faces" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "faces" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
--> statement-breakpoint
ALTER TABLE "face_merge_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "library_isolation" ON "face_merge_proposals" USING ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid)) WITH CHECK ("library_id" = (select nullif(current_setting('app.library_id', true), '')::uuid));
--> statement-breakpoint
-- People on a photo (plan A14): curated People, or a face in a named, shown group that an
-- editor hasn't removed. Every person filter, count and the People view reads this view.
-- security_invoker: the reader's row-level security applies, not the view owner's.
CREATE VIEW "item_people_effective" WITH (security_invoker = true) AS
  SELECT j.library_id, j.item_id, j.person_id FROM item_people j
  UNION
  SELECT i.library_id, i.id, g.person_id
  FROM face_groups g
  JOIN faces fa ON fa.group_id = g.id AND NOT fa.removed
  JOIN files f ON f.content_hash = fa.content_hash AND f.role = 'primary'
  JOIN items i ON i.id = f.item_id
  WHERE g.person_id IS NOT NULL AND NOT g.hidden;--> statement-breakpoint
CREATE OR REPLACE FUNCTION photos_search_texts(p_ids uuid[]) RETURNS TABLE (id uuid, text text)
LANGUAGE sql STABLE AS $$
  WITH
  tg AS (SELECT j.item_id, string_agg(t.name, ' ') AS s FROM item_tags j JOIN tags t ON t.id = j.tag_id
         WHERE j.item_id = ANY (p_ids) GROUP BY j.item_id),
  -- Curated and recognized people (ADR-0016, D16.2).
  pp AS (SELECT j.item_id, string_agg(p.name, ' ') AS s FROM item_people_effective j JOIN people p ON p.id = j.person_id
         WHERE j.item_id = ANY (p_ids) GROUP BY j.item_id),
  al AS (SELECT j.item_id, string_agg(a.title, ' ') AS s FROM album_items j JOIN albums a ON a.id = j.album_id
         WHERE j.item_id = ANY (p_ids) GROUP BY j.item_id),
  -- Every folder on the path, so a parent folder's name finds photos in its subfolders.
  fo AS (SELECT f.item_id, string_agg(DISTINCT replace(fo.path, '/', ' '), ' ') AS s
         FROM files f JOIN folders fo ON fo.id = f.folder_id
         WHERE f.item_id = ANY (p_ids) GROUP BY f.item_id)
  SELECT i.id, lower(concat_ws(' ', i.title, i.caption, i.cur_place, tg.s, pp.s, al.s, fo.s))
  FROM items i
  LEFT JOIN tg ON tg.item_id = i.id
  LEFT JOIN pp ON pp.item_id = i.id
  LEFT JOIN al ON al.item_id = i.id
  LEFT JOIN fo ON fo.item_id = i.id
  WHERE i.id = ANY (p_ids)
$$;
