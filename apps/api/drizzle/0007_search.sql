-- Search (D5.4). pg_trgm is a trusted extension: the database owner can create it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- The one definition of what plain-text search matches, set-based so a bulk edit of many
-- items is one pass. Callers refresh items with
--   update items i set search_text = s.text from photos_search_texts($ids) s where ...
CREATE OR REPLACE FUNCTION photos_search_texts(p_ids uuid[]) RETURNS TABLE (id uuid, text text)
LANGUAGE sql STABLE AS $$
  WITH
  tg AS (SELECT j.item_id, string_agg(t.name, ' ') AS s FROM item_tags j JOIN tags t ON t.id = j.tag_id
         WHERE j.item_id = ANY (p_ids) GROUP BY j.item_id),
  pp AS (SELECT j.item_id, string_agg(p.name, ' ') AS s FROM item_people j JOIN people p ON p.id = j.person_id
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
$$;--> statement-breakpoint
UPDATE "items" i SET "search_text" = s.text
FROM photos_search_texts(ARRAY(SELECT "id" FROM "items")) s WHERE s.id = i.id;--> statement-breakpoint
CREATE INDEX "items_search_trgm_idx" ON "items" USING gin ("search_text" gin_trgm_ops);
