import { createHash, randomInt } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type pg from 'pg';
import { withCodeLookup } from '../db/scope.ts';
import { inviteAlbums, invites } from '../db/schema.ts';

/**
 * Share invites (ADR-0009 D9.3–D9.5, ADR-0006 D6.4). One invite per person, granting albums;
 * deleting it (or letting it expire) ends that person's access on their next request.
 */

/** Crockford base32: no I, L, O or U, so codes read and type unambiguously. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 12; // 60 bits

export function generateCode(): string {
  let s = '';
  for (let i = 0; i < CODE_LENGTH; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

/** Upper-case, drop separators, and map look-alikes (I/L→1, O→0) per Crockford. */
export function normalizeCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s\-_.]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

export const formatCode = (code: string) => code.match(/.{1,4}/g)!.join('-');
export const hashCode = (code: string) =>
  createHash('sha256').update(normalizeCode(code)).digest('hex');
const looksLikeCode = (normalized: string) =>
  normalized.length === CODE_LENGTH && [...normalized].every((c) => ALPHABET.includes(c));

export interface InviteSummary {
  id: string;
  label: string;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expired: boolean;
  albums: { id: string; title: string }[];
}

export class InviteError extends Error {
  constructor(
    readonly code: 'label_required' | 'no_albums' | 'unknown_album' | 'bad_expiry',
    message: string,
  ) {
    super(message);
  }
}

/** Fields a viewer may see for a photo (D6.4). Nothing else leaves the server. */
export interface ViewerPhoto {
  id: string;
  hash: string;
  width: number | null;
  height: number | null;
  title: string | null;
  caption: string | null;
  localDate: string | null;
  precision: string | null;
  dateLabel: string | null;
  people: string[];
}

/** Visible to viewers: not trashed, not rejected, with a primary file (D6.4, D4.5, D4.6). */
const viewerVisible = sql`i.trashed_at is null and not i.rejected and i.primary_file_id is not null`;

/**
 * The invite a typed or linked code opens, if it exists and hasn't expired. Runs before any
 * library is known, so it reads the invite through the code-lookup policy (migration rls).
 */
export async function findInviteByCode(
  pool: pg.Pool,
  code: string,
): Promise<{ id: string; libraryId: string } | null> {
  const normalized = normalizeCode(code);
  if (!looksLikeCode(normalized)) return null;
  const codeHash = hashCode(normalized);
  return withCodeLookup(pool, codeHash, async (db) => {
    const [row] = (
      await db.execute<{ id: string; library_id: string }>(sql`
        select id, library_id from invites
        where code_hash = ${codeHash} and (expires_at is null or expires_at > now())`)
    ).rows;
    return row ? { id: row.id, libraryId: row.library_id } : null;
  });
}

export function createInviteService(db: Db) {
  const summaries = async (where = sql`true`): Promise<InviteSummary[]> => {
    const rows = await db.execute<{
      id: string;
      label: string;
      expires_at: Date | null;
      created_at: Date;
      last_used_at: Date | null;
      albums: { id: string; title: string }[];
    }>(sql`
      select v.id, v.label, v.expires_at, v.created_at, v.last_used_at,
        coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title) order by lower(a.title))
          from invite_albums ia join albums a on a.id = ia.album_id where ia.invite_id = v.id), '[]') as albums
      from invites v where ${where}
      order by v.created_at desc`);
    const now = Date.now();
    return rows.rows.map((r) => ({
      id: r.id,
      label: r.label,
      expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
      expired: !!r.expires_at && new Date(r.expires_at).getTime() <= now,
      albums: r.albums,
    }));
  };

  const checkAlbums = async (albumIds: string[]) => {
    const ids = [...new Set(albumIds)];
    if (ids.length === 0) throw new InviteError('no_albums', 'Choose at least one album to share.');
    const found = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from albums where id = any(${`{${ids.join(',')}}`}::uuid[])`,
    );
    if (found.rows[0]!.n !== ids.length)
      throw new InviteError('unknown_album', 'One of those albums no longer exists.');
    return ids;
  };
  const checkExpiry = (expiresAt: string | null | undefined) => {
    if (!expiresAt) return null;
    const d = new Date(expiresAt);
    if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) {
      throw new InviteError('bad_expiry', 'The expiry must be in the future.');
    }
    return d;
  };
  const checkLabel = (label: string) => {
    const l = label.trim();
    if (!l)
      throw new InviteError('label_required', 'Give the invite a label, such as who it is for.');
    return l.slice(0, 100);
  };

  return {
    list: () => summaries(),

    /** Returns the code once; only its hash is stored. */
    async create(input: { label: string; albumIds: string[]; expiresAt?: string | null }) {
      const label = checkLabel(input.label);
      const albumIds = await checkAlbums(input.albumIds);
      const expiresAt = checkExpiry(input.expiresAt);
      const code = generateCode();
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(invites)
          .values({ label, codeHash: hashCode(code), expiresAt })
          .returning({ id: invites.id });
        await tx
          .insert(inviteAlbums)
          .values(albumIds.map((albumId) => ({ inviteId: row!.id, albumId })));
        return row!.id;
      });
      return { invite: (await summaries(sql`v.id = ${id}`))[0]!, code: formatCode(code) };
    },

    async update(
      id: string,
      patch: { label?: string; albumIds?: string[]; expiresAt?: string | null },
    ) {
      const set: Partial<typeof invites.$inferInsert> = {};
      if (patch.label !== undefined) set.label = checkLabel(patch.label);
      if (patch.expiresAt !== undefined) set.expiresAt = checkExpiry(patch.expiresAt);
      const albumIds = patch.albumIds && (await checkAlbums(patch.albumIds));
      const ok = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: invites.id })
          .from(invites)
          .where(eq(invites.id, id))
          .for('update');
        if (!row) return false;
        if (Object.keys(set).length) await tx.update(invites).set(set).where(eq(invites.id, id));
        if (albumIds) {
          await tx.delete(inviteAlbums).where(eq(inviteAlbums.inviteId, id));
          await tx
            .insert(inviteAlbums)
            .values(albumIds.map((albumId) => ({ inviteId: id, albumId })));
        }
        return true;
      });
      return ok ? (await summaries(sql`v.id = ${id}`))[0]! : null;
    },

    /** Deleting ends the invite's viewer sessions straight away (cascade, D9.3). */
    async remove(id: string) {
      const r = await db.delete(invites).where(eq(invites.id, id)).returning({ id: invites.id });
      return r.length > 0;
    },

    /** Whether an invite still exists and hasn't expired (checked on every viewer request). */
    async isActive(inviteId: string): Promise<boolean> {
      const r = await db.execute(sql`
        select 1 from invites
        where id = ${inviteId} and (expires_at is null or expires_at > now())`);
      return r.rows.length > 0;
    },

    /** Records a viewer's visit, in the invite's library scope. */
    async touch(inviteId: string): Promise<void> {
      await db.execute(sql`update invites set last_used_at = now() where id = ${inviteId}`);
    },

    /** Albums an invite grants, with visible counts and covers. */
    async viewerAlbums(inviteId: string) {
      const rows = await db.execute<{
        id: string;
        title: string;
        description: string | null;
        count: number;
        cover_hash: string | null;
      }>(sql`
        select a.id, a.title, a.description,
          (select count(*)::int from album_items ai join items i on i.id = ai.item_id
            where ai.album_id = a.id and ${viewerVisible}) as count,
          (select f.content_hash from album_items ai join items i on i.id = ai.item_id
             join files f on f.id = i.primary_file_id
            where ai.album_id = a.id and ${viewerVisible}
            order by (i.id = a.cover_item_id) desc, ai.position collate "C" limit 1) as cover_hash
        from invite_albums ia join albums a on a.id = ia.album_id
        where ia.invite_id = ${inviteId}
        order by lower(a.title)`);
      return rows.rows.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        count: r.count,
        coverHash: r.cover_hash,
      }));
    },

    /** One granted album's photos in the owner's order, or null if not granted. */
    async viewerAlbum(inviteId: string, albumId: string) {
      const album = (await this.viewerAlbums(inviteId)).find((a) => a.id === albumId);
      if (!album) return null;
      const rows = await db.execute<{
        id: string;
        hash: string;
        width: number | null;
        height: number | null;
        title: string | null;
        caption: string | null;
        local_date: string | null;
        precision: string | null;
        date_label: string | null;
        people: string[];
      }>(sql`
        select i.id, f.content_hash as hash, m.width, m.height, i.title, i.caption,
          i.eff_local_date::text as local_date, i.eff_date_precision::text as precision,
          i.eff_date_label as date_label,
          array(select p.name from item_people j join people p on p.id = j.person_id
                where j.item_id = i.id order by lower(p.name)) as people
        from album_items ai
        join items i on i.id = ai.item_id
        join files f on f.id = i.primary_file_id
        left join extracted_metadata m on m.file_id = f.id
        where ai.album_id = ${albumId} and ${viewerVisible}
        order by ai.position collate "C", i.id
        limit 5000`);
      const photos: ViewerPhoto[] = rows.rows.map((r) => ({
        id: r.id,
        hash: r.hash,
        width: r.width,
        height: r.height,
        title: r.title,
        caption: r.caption,
        localDate: r.local_date,
        precision: r.precision,
        dateLabel: r.date_label,
        people: r.people,
      }));
      return { album, photos };
    },

    /** May this invite see this image? Only visible members of granted albums. */
    async canSeeHash(inviteId: string, hash: string): Promise<boolean> {
      const r = await db.execute(sql`
        select 1 from invite_albums ia
        join album_items ai on ai.album_id = ia.album_id
        join items i on i.id = ai.item_id
        join files f on f.id = i.primary_file_id
        where ia.invite_id = ${inviteId} and f.content_hash = ${hash} and ${viewerVisible}
        limit 1`);
      return r.rows.length > 0;
    },
  };
}

export type InviteService = ReturnType<typeof createInviteService>;
