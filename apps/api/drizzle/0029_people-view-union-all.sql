-- UNION ALL lets the planner push a person or item filter into both halves (a person on a
-- photo may appear twice, curated and recognized: readers count distinct).
CREATE OR REPLACE VIEW "item_people_effective" WITH (security_invoker = true) AS
  SELECT j.library_id, j.item_id, j.person_id FROM item_people j
  UNION ALL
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
  -- Driven from the given items (through their primary file's faces), so the cost follows the
  -- number of items refreshed, not the number of recognized faces in the library.
  pe AS (SELECT j.item_id, j.person_id FROM item_people j WHERE j.item_id = ANY (p_ids)
         UNION ALL
         SELECT f.item_id, g.person_id
         FROM files f
         JOIN faces fa ON fa.content_hash = f.content_hash AND NOT fa.removed
         JOIN face_groups g ON g.id = fa.group_id AND g.person_id IS NOT NULL AND NOT g.hidden
         WHERE f.item_id = ANY (p_ids) AND f.role = 'primary'),
  pp AS (SELECT pe.item_id, string_agg(DISTINCT p.name, ' ') AS s FROM pe JOIN people p ON p.id = pe.person_id
         GROUP BY pe.item_id),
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
