import { eq, sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { faceGroups, faceMergeProposals, faceScans, faces, settings } from '../db/schema.ts';
import { libraryJob, librarySingleton } from '../jobs/library-jobs.ts';
import { Queues } from '../jobs/queues.ts';
import { refreshSearchText } from '../library/search-index.ts';
import { type BlobStore, keys } from '../storage/blob-store.ts';
import type { DetectedFace, FaceEngine } from './engine.ts';

/**
 * Face recognition in a library (ADR-0016, D16.1, D16.2; plan A13, A14). Off until the
 * library's admin switches it on. Faces are found in each photo's preview on the server;
 * a new face joins the nearest group whose centroid is close enough, else starts a group.
 * Editors name, merge, move, remove and hide; nothing here leaves the installation.
 */

/**
 * A face joins the nearest group within this cosine distance. Chosen on public-domain
 * portraits (scripts/fetch-face-portraits.sh) with SFace: the same person 0.01–0.65 apart
 * (35 years between photos at the top), different people 0.72 and more.
 */
export const JOIN_DISTANCE = 0.6;
/** Groups closer than this are offered to editors as "Same person?". */
export const PROPOSE_DISTANCE = 0.7;
const SWEEP_BATCH = 5000;
const ENABLED_KEY = 'facesEnabled';

type Boss = Pick<PgBoss, 'insert'>;
type Exec = Pick<Db, 'execute'>;

export const vector = (v: ArrayLike<number>) =>
  `[${Array.from(v, (x) => Number(x.toFixed(6))).join(',')}]`;

export async function facesEnabled(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, ENABLED_KEY));
  return row?.value === true;
}

/** Items whose recognized people may change when these groups or faces change. */
async function itemsOf(db: Exec, where: ReturnType<typeof sql>): Promise<string[]> {
  const r = await db.execute<{ id: string }>(sql`
    select distinct f.item_id as id from faces fa
    join files f on f.content_hash = fa.content_hash and f.role = 'primary'
    where ${where}`);
  return r.rows.map((x) => x.id);
}

/**
 * Switching on queues every photo (D16.1); switching off deletes faces, groups and proposals
 * in one transaction. Curated People stay.
 */
export async function setFacesEnabled(db: Db, boss: Boss, enabled: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(settings)
      .values({ key: ENABLED_KEY, value: enabled })
      .onConflictDoUpdate({
        target: [settings.libraryId, settings.key],
        set: { value: enabled, updatedAt: new Date() },
      });
    if (!enabled) {
      const affected = await itemsOf(tx, sql`fa.group_id is not null`);
      await tx.delete(faceMergeProposals);
      await tx.delete(faces);
      await tx.delete(faceGroups);
      await tx.delete(faceScans);
      await refreshSearchText(tx, affected);
    }
  });
  if (enabled) await sweepFaces(db, boss);
}

/** Contents with a ready preview not yet scanned for faces, newest first. */
export async function pendingFaceScans(db: Db, limit = SWEEP_BATCH): Promise<string[]> {
  const r = await db.execute<{ content_hash: string }>(sql`
    select d.content_hash
    from derivatives d
    join files f on f.content_hash = d.content_hash and f.role = 'primary' and f.missing_since is null
    join items i on i.id = f.item_id
    left join face_scans s on s.content_hash = d.content_hash
    where d.kind = 'preview' and d.status = 'ready' and s.content_hash is null
    group by d.content_hash
    order by max(i.eff_sort_at) desc nulls last
    limit ${limit}`);
  return r.rows.map((x) => x.content_hash);
}

export async function queueFaceScans(boss: Boss, hashes: string[], priority = 0) {
  for (let i = 0; i < hashes.length; i += 1000) {
    await boss.insert(
      Queues.faces,
      hashes.slice(i, i + 1000).map((hash) => ({
        data: libraryJob({ hash }),
        singletonKey: librarySingleton(hash),
        priority,
      })),
    );
  }
}

export async function sweepFaces(db: Db, boss: Boss): Promise<number> {
  if (!(await facesEnabled(db))) return 0;
  const hashes = await pendingFaceScans(db);
  await queueFaceScans(boss, hashes);
  return hashes.length;
}

/** Recomputes groups' centroids and counts; drops groups left without faces. */
async function refreshGroups(db: Exec, ids: (string | null | undefined)[]): Promise<void> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return;
  const arr = `{${list.join(',')}}`;
  await db.execute(sql`
    update face_groups g set centroid = s.c, face_count = s.n
    from (
      select fa.group_id, avg(fa.embedding) as c, count(*)::int as n
      from faces fa where fa.group_id = any(${arr}::uuid[]) and not fa.removed
      group by fa.group_id
    ) s
    where g.id = s.group_id`);
  await db.execute(sql`
    delete from face_groups g where g.id = any(${arr}::uuid[])
      and not exists (select 1 from faces fa where fa.group_id = g.id and not fa.removed)`);
}

/**
 * Stores one photo's faces and groups them (A13). Runs under a per-library lock so two
 * workers can't start two groups for the same new person.
 */
export async function storeFaces(
  db: Db,
  hash: string,
  model: string,
  found: DetectedFace[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('faces:' || current_setting('app.library_id')))`,
    );
    const [done] = (
      await tx.execute<{ n: number }>(
        sql`select count(*)::int as n from face_scans where content_hash = ${hash}`,
      )
    ).rows;
    if (done!.n) return;
    const touched: string[] = [];
    for (const f of found) {
      const e = vector(f.embedding);
      const [near] = (
        await tx.execute<{ id: string; d: number }>(sql`
          select id, centroid <=> ${e}::vector as d from face_groups
          order by centroid <=> ${e}::vector limit 1`)
      ).rows;
      let group = near && near.d <= JOIN_DISTANCE ? near.id : null;
      if (!group) {
        const [g] = (
          await tx.execute<{ id: string }>(
            sql`insert into face_groups (centroid, face_count) values (${e}::vector, 0) returning id`,
          )
        ).rows;
        group = g!.id;
      }
      await tx.execute(sql`
        insert into faces (content_hash, x, y, w, h, score, embedding, group_id)
        values (${hash}, ${f.box.x}, ${f.box.y}, ${f.box.w}, ${f.box.h}, ${f.score}, ${e}::vector, ${group})`);
      touched.push(group);
    }
    await refreshGroups(tx, touched);
    await tx.execute(sql`
      insert into face_scans (content_hash, model, faces) values (${hash}, ${model}, ${found.length})`);
    await refreshSearchText(tx, await itemsOf(tx, sql`fa.content_hash = ${hash}`));
  });
}

/** Faces of contents no file in the library has any more (after Forget). */
export async function dropOrphanedFaces(db: Exec): Promise<void> {
  const r = await db.execute<{ group_id: string | null }>(sql`
    delete from faces fa
    where not exists (select 1 from files f where f.content_hash = fa.content_hash)
    returning fa.group_id`);
  await db.execute(sql`
    delete from face_scans s
    where not exists (select 1 from files f where f.content_hash = s.content_hash)`);
  await refreshGroups(
    db,
    r.rows.map((x) => x.group_id),
  );
}

/** The face job: finds and groups the faces in one photo content. */
export async function scanFaces(
  db: Db,
  blob: BlobStore,
  engine: FaceEngine,
  libraryId: string,
  hash: string,
): Promise<'done' | 'skipped'> {
  if (!(await facesEnabled(db))) return 'skipped';
  const [have] = (
    await db.execute<{ n: number }>(
      sql`select count(*)::int as n from face_scans where content_hash = ${hash}`,
    )
  ).rows;
  if (have!.n) return 'skipped';
  let preview: Buffer;
  try {
    preview = await blob.getBuffer(keys.derived(libraryId, hash, 'preview'));
  } catch {
    return 'skipped';
  }
  const found = await engine.detect(preview);
  // Switched off while detecting: store nothing.
  if (!(await facesEnabled(db))) return 'skipped';
  await storeFaces(db, hash, engine.model, found);
  return 'done';
}

/** Recomputes "Same person?" proposals (nightly): close groups not already decided. */
export async function proposeMerges(db: Db): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`delete from face_merge_proposals where not dismissed`);
    const r = await tx.execute(sql`
      insert into face_merge_proposals (group_a, group_b, distance)
      select least(g.id, n.id), greatest(g.id, n.id), min(n.d)
      from face_groups g
      cross join lateral (
        select o.id, o.centroid <=> g.centroid as d from face_groups o
        where o.id <> g.id and not o.hidden
        order by o.centroid <=> g.centroid limit 5
      ) n
      where not g.hidden and n.d < ${PROPOSE_DISTANCE}
        -- Two groups already named as different people aren't proposed.
        and not exists (
          select 1 from face_groups a, face_groups b
          where a.id = g.id and b.id = n.id and a.person_id is not null
            and b.person_id is not null and a.person_id <> b.person_id)
      group by 1, 2
      on conflict (library_id, group_a, group_b) do nothing`);
    return r.rowCount ?? 0;
  });
}

export interface FaceProgress {
  enabled: boolean;
  /** Photo contents with a preview, and how many were scanned for faces. */
  total: number;
  done: number;
  faces: number;
  groups: number;
}

export async function faceProgress(db: Db): Promise<FaceProgress> {
  const [r] = (
    await db.execute<{ total: number; done: number; faces: number; groups: number }>(sql`
      with c as (
        select distinct f.content_hash from files f
        join derivatives d on d.content_hash = f.content_hash and d.kind = 'preview' and d.status = 'ready'
        where f.role = 'primary' and f.missing_since is null
      )
      select (select count(*)::int from c) as total,
        (select count(*)::int from c join face_scans s on s.content_hash = c.content_hash) as done,
        (select count(*)::int from faces where not removed) as faces,
        (select count(*)::int from face_groups) as groups`)
  ).rows;
  return { enabled: await facesEnabled(db), ...r! };
}

export class FaceError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
  }
}

async function groupItems(db: Exec, groupIds: string[]): Promise<string[]> {
  if (!groupIds.length) return [];
  return itemsOf(db, sql`fa.group_id = any(${`{${groupIds.join(',')}}`}::uuid[])`);
}

/** Editors' actions on groups and faces (D16.2). Each refreshes the photos' search text. */
export function createFaceActions(db: Db) {
  async function inTx<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('faces:' || current_setting('app.library_id')))`,
      );
      return fn(tx as unknown as Db);
    });
  }
  const exists = async (tx: Exec, table: 'face_groups' | 'faces', id: string) => {
    const r = await tx.execute(sql`select 1 from ${sql.identifier(table)} where id = ${id}`);
    if (!r.rows.length) throw new FaceError(`no such ${table === 'faces' ? 'face' : 'group'}`, 404);
  };

  return {
    /** Names a group (linking or creating the person), or unnames it with null. */
    async updateGroup(id: string, patch: { name?: string | null; hidden?: boolean }) {
      await inTx(async (tx) => {
        await exists(tx, 'face_groups', id);
        if (patch.name !== undefined) {
          let personId: string | null = null;
          const name = patch.name?.trim();
          if (name) {
            const [p] = (
              await tx.execute<{ id: string }>(sql`
                insert into people (name) values (${name})
                on conflict (library_id, lower(name)) do update set name = people.name
                returning id`)
            ).rows;
            personId = p!.id;
          }
          await tx.execute(sql`update face_groups set person_id = ${personId} where id = ${id}`);
        }
        if (patch.hidden !== undefined) {
          await tx.execute(sql`update face_groups set hidden = ${patch.hidden} where id = ${id}`);
        }
        await refreshSearchText(tx, await groupItems(tx, [id]));
      });
    },

    /** Moves every face of `from` into `into`; `into` keeps its name, else takes `from`'s. */
    async mergeGroups(from: string, into: string) {
      if (from === into) throw new FaceError('a group cannot be merged into itself', 409);
      await inTx(async (tx) => {
        await exists(tx, 'face_groups', from);
        await exists(tx, 'face_groups', into);
        const items = await groupItems(tx, [from, into]);
        await tx.execute(sql`
          update face_groups g set person_id = coalesce(g.person_id, (select person_id from face_groups where id = ${from}))
          where g.id = ${into}`);
        await tx.execute(sql`update faces set group_id = ${into} where group_id = ${from}`);
        await tx.execute(sql`delete from face_groups where id = ${from}`);
        await refreshGroups(tx, [into]);
        await refreshSearchText(tx, items);
      });
    },

    /** Puts a face in another group, or a new group of its own (null). It stays there. */
    async moveFace(faceId: string, groupId: string | null) {
      await inTx(async (tx) => {
        await exists(tx, 'faces', faceId);
        if (groupId) await exists(tx, 'face_groups', groupId);
        const [f] = (
          await tx.execute<{ group_id: string | null; embedding: string }>(
            sql`select group_id, embedding::text from faces where id = ${faceId}`,
          )
        ).rows;
        let target = groupId;
        if (!target) {
          const [g] = (
            await tx.execute<{ id: string }>(
              sql`insert into face_groups (centroid) values (${f!.embedding}::vector) returning id`,
            )
          ).rows;
          target = g!.id;
        }
        const items = await groupItems(
          tx,
          [f!.group_id, target].filter((x): x is string => !!x),
        );
        await tx.execute(sql`
          update faces set group_id = ${target}, pinned = true, removed = false where id = ${faceId}`);
        await refreshGroups(tx, [f!.group_id, target]);
        await refreshSearchText(tx, items);
      });
    },

    /** Takes a face out of its group: it stands for nobody and isn't regrouped. */
    async removeFace(faceId: string) {
      await inTx(async (tx) => {
        await exists(tx, 'faces', faceId);
        const [f] = (
          await tx.execute<{ group_id: string | null }>(
            sql`select group_id from faces where id = ${faceId}`,
          )
        ).rows;
        const items = await groupItems(tx, f!.group_id ? [f!.group_id] : []);
        await tx.execute(
          sql`update faces set removed = true, pinned = false, group_id = null where id = ${faceId}`,
        );
        await refreshGroups(tx, [f!.group_id]);
        await refreshSearchText(tx, items);
      });
    },

    /** "Not the same person": the proposal isn't offered again. */
    async dismissProposal(a: string, b: string) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      const r = await db.execute(sql`
        update face_merge_proposals set dismissed = true where group_a = ${lo} and group_b = ${hi}`);
      if (!r.rowCount) throw new FaceError('no such proposal', 404);
    },
  };
}

export type FaceActions = ReturnType<typeof createFaceActions>;

export interface FaceSummary {
  id: string;
  hash: string;
  box: { x: number; y: number; w: number; h: number };
}

export interface PeopleView {
  people: {
    id: string;
    name: string;
    count: number;
    cover: FaceSummary | null;
    coverHash: string | null;
  }[];
  groups: { id: string; faceCount: number; cover: FaceSummary | null }[];
  proposals: {
    a: { id: string; name: string | null; cover: FaceSummary | null };
    b: { id: string; name: string | null; cover: FaceSummary | null };
  }[];
}

type CoverRow = {
  cover_id: string | null;
  cover_hash: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
};
const cover = (r: CoverRow): FaceSummary | null =>
  r.cover_id
    ? { id: r.cover_id, hash: r.cover_hash!, box: { x: r.x, y: r.y, w: r.w, h: r.h } }
    : null;

/** The best face of a group, as a lateral join's columns. */
const coverOf = (group: ReturnType<typeof sql>) => sql`
  left join lateral (
    select fa.id as cover_id, fa.content_hash as cover_hash, fa.x, fa.y, fa.w, fa.h
    from faces fa where fa.group_id = ${group} and not fa.removed
    order by fa.w * fa.h * fa.score desc limit 1
  ) c on true`;

/**
 * The People view (D16.2): named people (curated or recognized) with a cover face and photo
 * count; for editors, unnamed groups largest first and "Same person?" proposals.
 */
export async function peopleView(db: Db, opts: { editor: boolean }): Promise<PeopleView> {
  const people = await db.execute<
    { id: string; name: string; count: number; cover_hash_item: string | null } & CoverRow
  >(sql`
    with n as (
      select e.person_id, count(distinct e.item_id)::int as count, min(f.content_hash) as hash
      from item_people_effective e
      join items i on i.id = e.item_id and i.trashed_at is null
      left join files f on f.id = i.primary_file_id
      group by e.person_id
    )
    -- The cover face is looked up once per person.
    select p.id, p.name, n.count, n.hash as cover_hash_item, c.*
    from n join people p on p.id = n.person_id
    left join lateral (
      select fa.id as cover_id, fa.content_hash as cover_hash, fa.x, fa.y, fa.w, fa.h
      from face_groups g join faces fa on fa.group_id = g.id and not fa.removed
      where g.person_id = p.id and not g.hidden
      order by fa.w * fa.h * fa.score desc limit 1
    ) c on true
    order by n.count desc, lower(p.name)`);
  const view: PeopleView = {
    people: people.rows.map((r) => ({
      id: r.id,
      name: r.name,
      count: r.count,
      cover: cover(r),
      coverHash: r.cover_id ? null : r.cover_hash_item,
    })),
    groups: [],
    proposals: [],
  };
  if (!opts.editor) return view;
  const groups = await db.execute<{ id: string; face_count: number } & CoverRow>(sql`
    select g.id, g.face_count, c.* from face_groups g ${coverOf(sql`g.id`)}
    where g.person_id is null and not g.hidden
    order by g.face_count desc, g.created_at limit 100`);
  view.groups = groups.rows.map((r) => ({ id: r.id, faceCount: r.face_count, cover: cover(r) }));
  const proposals = await db.execute<{
    a: string;
    b: string;
    a_name: string | null;
    b_name: string | null;
    a_cover: FaceSummary | null;
    b_cover: FaceSummary | null;
  }>(sql`
    select m.group_a as a, m.group_b as b, pa.name as a_name, pb.name as b_name,
      (select json_build_object('id', fa.id, 'hash', fa.content_hash, 'box', json_build_object('x', fa.x, 'y', fa.y, 'w', fa.w, 'h', fa.h))
        from faces fa where fa.group_id = m.group_a and not fa.removed order by fa.w * fa.h * fa.score desc limit 1) as a_cover,
      (select json_build_object('id', fa.id, 'hash', fa.content_hash, 'box', json_build_object('x', fa.x, 'y', fa.y, 'w', fa.w, 'h', fa.h))
        from faces fa where fa.group_id = m.group_b and not fa.removed order by fa.w * fa.h * fa.score desc limit 1) as b_cover
    from face_merge_proposals m
    join face_groups ga on ga.id = m.group_a left join people pa on pa.id = ga.person_id
    join face_groups gb on gb.id = m.group_b left join people pb on pb.id = gb.person_id
    where not m.dismissed
    order by m.distance limit 50`);
  view.proposals = proposals.rows.map((r) => ({
    a: { id: r.a, name: r.a_name, cover: r.a_cover },
    b: { id: r.b, name: r.b_name, cover: r.b_cover },
  }));
  return view;
}

/** Faces in one photo content, for the detail panel and face crops. */
export async function facesOf(
  db: Db,
  hash: string,
): Promise<
  {
    id: string;
    box: { x: number; y: number; w: number; h: number };
    groupId: string | null;
    personId: string | null;
    name: string | null;
  }[]
> {
  const r = await db.execute<{
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    group_id: string | null;
    person_id: string | null;
    name: string | null;
  }>(sql`
    select fa.id, fa.x, fa.y, fa.w, fa.h, fa.group_id, g.person_id, p.name
    from faces fa
    left join face_groups g on g.id = fa.group_id and not g.hidden
    left join people p on p.id = g.person_id
    where fa.content_hash = ${hash} and not fa.removed
    order by fa.x`);
  return r.rows.map((x) => ({
    id: x.id,
    box: { x: x.x, y: x.y, w: x.w, h: x.h },
    groupId: x.group_id,
    personId: x.person_id,
    name: x.name,
  }));
}

/** A face's photo and box, for its crop. */
export async function faceBox(
  db: Db,
  id: string,
): Promise<{ hash: string; x: number; y: number; w: number; h: number } | null> {
  const [r] = (
    await db.execute<{ hash: string; x: number; y: number; w: number; h: number }>(
      sql`select content_hash as hash, x, y, w, h from faces where id = ${id}`,
    )
  ).rows;
  return r ?? null;
}
