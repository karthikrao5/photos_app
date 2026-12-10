import type { ItemSuggestions } from '@photos/shared';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { refreshAnalysisText } from './analysis-text.ts';
import type { EditResult, EditService } from './edits.ts';
import { type ListQuery, type Selection, listOrder, listWhere } from './lists.ts';

/**
 * Suggestions from photo analysis in the app (ADR-0015, D15.3): shown in the detail panel,
 * accepted as curated tags through the edit service, or hidden.
 */
const uuidArray = (ids: string[]) => `{${ids.join(',')}}`;

export class SuggestionError extends Error {
  constructor(
    readonly code: 'not_suggested',
    message: string,
  ) {
    super(message);
  }
}

/** What analysis says about one photo content, or null if it hasn't been analyzed. */
export async function suggestionsFor(db: Db, hash: string): Promise<ItemSuggestions | null> {
  const r = await db.execute<{
    status: 'done' | 'failed';
    model: string;
    analyzed_at: Date;
    description: string | null;
    ocr_text: string | null;
    categories: string;
    place_guess: string | null;
    place_guess_kind: 'landmark' | 'city' | 'region' | 'country' | null;
  }>(sql`
    select status, model, analyzed_at, description, ocr_text, categories::text, place_guess, place_guess_kind
    from analysis_results where content_hash = ${hash}`);
  const row = r.rows[0];
  if (!row) return null;
  const tags = await db.execute<{ tag: string; hidden: boolean }>(sql`
    select tag, hidden_at is not null as hidden from analysis_tags
    where content_hash = ${hash} order by tag`);
  const categories = row.categories.replace(/^\{|\}$/g, '');
  return {
    status: row.status,
    model: row.model,
    analyzedAt: new Date(row.analyzed_at).toISOString(),
    tags: tags.rows,
    categories: categories ? (categories.split(',') as ItemSuggestions['categories']) : [],
    description: row.description,
    ocrText: row.ocr_text,
    placeGuess:
      row.place_guess && row.place_guess_kind
        ? { name: row.place_guess, kind: row.place_guess_kind }
        : null,
  };
}

/**
 * Accepts a suggested tag for every selected photo that has it (not hidden): one ordinary,
 * undoable tag edit (D3.4). The suggestion stays; the tag is then curated as well.
 */
export async function acceptSuggestedTag(
  db: Db,
  edits: EditService,
  selection: Selection,
  tag: string,
): Promise<EditResult & { withSuggestion: number }> {
  const name = tag.trim().toLowerCase();
  const scope =
    'ids' in selection
      ? sql`items.id = any(${uuidArray(selection.ids)}::uuid[])`
      : sql`${listWhere(selection.query as ListQuery)}
          and not (items.id = any(${uuidArray(selection.exclude ?? [])}::uuid[]))`;
  const order = 'ids' in selection ? [sql`items.id`] : listOrder(selection.query as ListQuery);
  const ids = (
    await db.execute<{ id: string }>(sql`
      select items.id from items
      where ${scope}
        and exists (select 1 from files f join analysis_tags s on s.content_hash = f.content_hash
          where f.item_id = items.id and f.role = 'primary' and s.tag = ${name} and s.hidden_at is null)
      order by ${sql.join(order, sql`, `)}`)
  ).rows.map((r) => r.id);
  if (ids.length === 0) {
    throw new SuggestionError(
      'not_suggested',
      `None of these photos has the suggestion “${name}”.`,
    );
  }
  const result = await edits.apply({ ids }, { addTags: [name] });
  return { ...result, withSuggestion: ids.length };
}

/** Hides a suggested tag (or shows it again): hidden ones don't match searches (D15.3). */
export async function setSuggestionHidden(
  db: Db,
  hash: string,
  tag: string,
  hidden: boolean,
): Promise<boolean> {
  const r = await db.execute(sql`
    update analysis_tags set hidden_at = ${hidden ? sql`coalesce(hidden_at, now())` : sql`null`}
    where content_hash = ${hash} and tag = ${tag.trim().toLowerCase()}`);
  if (!r.rowCount) return false;
  await refreshAnalysisText(db, { hashes: [hash] });
  return true;
}
