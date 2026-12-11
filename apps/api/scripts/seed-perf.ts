/**
 * Scale seed (plan chunk 12, D1.2): adds N items (default 100,000) to the dev database with
 * realistic spreads of dates (some approximate, some undated), tags, people, albums and folders.
 * Every item reuses one of the library's real files that already has generated images, so the
 * grid displays properly. Scan a few real photos first.
 *
 *   pnpm seed:perf [--count 100000]    add the seed (replacing a previous one)
 *   pnpm seed:perf --reset             remove it
 *   --library <id>                     seed this library (default: the one with most items)
 *
 * Runs as the app's database role on one connection scoped to the library, so row-level
 * security keeps every read and write inside it (ADR-0010, D10.5).
 *
 * Seeded files live under the virtual folder "perf-seed/"; they aren't on disk, so don't run a
 * scan while the seed is loaded (it would mark them missing). The duplicates report will show
 * the reused files as duplicates.
 */
import { CLIP_MODEL } from '../src/similarity/clip.ts';
import { generateNKeysBetween } from 'fractional-indexing';
import { sql } from 'drizzle-orm';
import { createDb, type Db } from '../src/db/client.ts';
import { pickLibrary } from './library-arg.ts';
import { refreshEffective } from '../src/library/effective.ts';
import { refreshSearchText } from '../src/library/search-index.ts';

const ROOT = 'perf-seed';
const META_KEY_PREFIX = 'perf_seed';

const TAGS = [
  'beach',
  'hiking',
  'birthday',
  'christmas',
  'food',
  'garden',
  'snow',
  'city',
  'museum',
  'concert',
  'wedding',
  'graduation',
  'pets',
  'cat',
  'dog',
  'sunset',
  'mountains',
  'lake',
  'road trip',
  'camping',
  'school',
  'work',
  'friends',
  'party',
  'architecture',
  'flowers',
  'night',
  'rain',
  'autumn',
  'spring',
];
const PEOPLE = [
  'Anna',
  'Ben',
  'Chloe',
  'David',
  'Emma',
  'Farid',
  'Grace',
  'Hiro',
  'Isla',
  'Jonas',
  'Kai',
  'Lena',
  'Maya',
  'Noah',
  'Omar',
  'Priya',
  'Quinn',
  'Rosa',
  'Sam',
  'Tara',
  'Uma',
  'Victor',
  'Wen',
  'Yusuf',
];
const PLACES = [
  'Lisbon',
  'Kyoto',
  'Grandma’s house',
  'Lake Tahoe',
  'Berlin',
  'Home',
  'Cape Town',
  'Oaxaca',
];

const args = process.argv.slice(2);
const count = Number(args[args.indexOf('--count') + 1]) || 100_000;
const reset = args.includes('--reset');

// One connection: the seed uses temp tables, and the library scope is a session setting.
const { db, pool } = createDb(process.env.DATABASE_URL!);
pool.options.max = 1;
const library = await (async () => {
  const admin = createDb(process.env.DATABASE_ADMIN_URL!);
  try {
    return await pickLibrary(admin.db, args);
  } finally {
    await admin.pool.end();
  }
})();
await db.execute(sql`select set_config('app.library_id', ${library.id}, false)`);
const META_KEY = `${META_KEY_PREFIX}:${library.id}`;
const t0 = Date.now();
const log = (msg: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

async function retryDeadlock<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: string; cause?: { code?: string } }).cause?.code;
      if (code !== '40P01' || i >= tries) throw err;
      log(`deadlock with the worker; retrying (${i})`);
    }
  }
}

async function removeSeed(db: Db) {
  const meta = (
    await db.execute<{
      value: { tags: string[]; people: string[]; albums: string[]; faceGroups?: string[] };
    }>(sql`select value from app_meta where key = ${META_KEY}`)
  ).rows[0]?.value;
  const r = await db.execute(sql`
    delete from items where id in (select item_id from files where path like ${`${ROOT}/%`})`);
  if (meta) {
    const arr = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;
    await db.execute(sql`delete from albums where id = any(${arr(meta.albums)})`);
    if (meta.faceGroups?.length) {
      await db.execute(sql`delete from faces where group_id = any(${arr(meta.faceGroups)})`);
      await db.execute(sql`delete from face_groups where id = any(${arr(meta.faceGroups)})`);
    }
    await db.execute(sql`delete from face_scans where model = 'perf-seed'`);
    // Tags and people the seed created, unless the owner has used them since.
    await db.execute(sql`delete from tags t where t.id = any(${arr(meta.tags)})
      and not exists (select 1 from item_tags x where x.tag_id = t.id)`);
    await db.execute(sql`delete from people p where p.id = any(${arr(meta.people)})
      and not exists (select 1 from item_people x where x.person_id = p.id)`);
  }
  await db.execute(sql`delete from folders where path = ${ROOT} or path like ${`${ROOT}/%`}`);
  await db.execute(sql`delete from image_embeddings e
    where not exists (select 1 from files f where f.content_hash = e.content_hash)`);
  await db.execute(sql`delete from app_meta where key = ${META_KEY}`);
  log(`removed ${r.rowCount ?? 0} seeded items`);
}

async function seed(db: Db) {
  const samples = (
    await db.execute<{
      hash: string;
      width: number | null;
      height: number | null;
      format: string;
    }>(sql`
      select distinct on (f.content_hash) f.content_hash as hash, m.width, m.height, f.format::text as format
      from files f
      join derivatives d on d.content_hash = f.content_hash and d.kind = 'preview' and d.status = 'ready'
      left join extracted_metadata m on m.file_id = f.id
      where f.path not like ${`${ROOT}/%`} and f.missing_since is null
      limit 50`)
  ).rows;
  if (samples.length === 0) {
    throw new Error(
      'No real photos with generated previews: scan or upload a few photos first, then seed.',
    );
  }
  // Seeded files go under perf-seed/ in the library's folder source (they aren't on disk: don't
  // scan before removing them with --reset), or in its uploads for a library without a folder.
  const root = (
    await db.execute<{ id: string; source_id: string }>(
      sql`select fo.id, fo.source_id from folders fo join sources s on s.id = fo.source_id
          where fo.path = '' order by (s.kind = 'folder') desc limit 1`,
    )
  ).rows[0];
  if (!root) throw new Error('No photos yet: scan a folder or upload a few photos first.');
  const src = root.source_id;
  log(
    `seeding ${count.toLocaleString()} items into "${library.name}" from ${samples.length} real files`,
  );

  await db.execute(
    sql`create temp table seed_samples (i int, hash text, width int, height int, format text)`,
  );
  await db.execute(sql`insert into seed_samples
    select ord - 1, s->>'hash', (s->>'width')::int, (s->>'height')::int, s->>'format'
    from jsonb_array_elements(${JSON.stringify(samples)}::jsonb) with ordinality as t(s, ord)`);

  // One row per item, with its random draws, so every later insert agrees.
  await db.execute(sql`
    create temp table seed as
    select n,
      gen_random_uuid() as item_id,
      gen_random_uuid() as file_id,
      (n % ${samples.length}) as sample,
      -- Skewed toward recent years, like real libraries: 2004 to 2025.
      timestamp '2004-01-01' + (1 - power(random(), 1.6)) * interval '21 years 11 months' as taken,
      random() as r_undated, random() as r_inbox, random() as r_fav, random() as r_rej, random() as r_trash,
      random() as r_title, random() as r_approx, random() as r_gps, random() as r_place
    from generate_series(1, ${count}) n`);
  // Temp tables have no statistics until analyzed: without them the inserts below can pick a
  // nested loop and take minutes.
  await db.execute(sql`analyze seed, seed_samples`);
  await db.execute(sql`alter table seed add primary key (n)`);
  log('drew random values');

  // Folders: perf-seed/YYYY/MM.
  await db.execute(
    sql`insert into folders (source_id, path, parent_id, name, depth) values (${src}, ${ROOT}, ${root.id}, ${ROOT}, 1)`,
  );
  await db.execute(sql`
    insert into folders (source_id, path, parent_id, name, depth)
    select ${src}, ${ROOT} || '/' || y,
      (select id from folders where source_id = ${src} and path = ${ROOT}), y::text, 2
    from (select distinct extract(year from taken)::int y from seed) s`);
  await db.execute(sql`
    insert into folders (source_id, path, parent_id, name, depth)
    select ${src}, ${ROOT} || '/' || y || '/' || lpad(m::text, 2, '0'),
      (select id from folders where source_id = ${src} and path = ${ROOT} || '/' || y),
      lpad(m::text, 2, '0'), 3
    from (select distinct extract(year from taken)::int y, extract(month from taken)::int m from seed) s`);

  await db.execute(sql`
    insert into items (id, primary_file_id, inbox, reviewed_at, trashed_at, favorite, rejected, title, caption,
      cur_date_precision, cur_local_time, cur_range_end, cur_date_label, cur_place, created_at)
    select item_id, file_id,
      r_inbox < 0.25,
      case when r_inbox >= 0.25 then now() end,
      case when r_trash < 0.01 then now() - (r_trash * 1000) * interval '1 day' end,
      r_fav < 0.05,
      r_rej < 0.03,
      case when r_title < 0.08 then (array['Morning walk','Family dinner','First day','View from the top','Road trip','Old friends'])[1 + n % 6] || ' ' || n end,
      case when r_title < 0.03 then 'A caption for photo ' || n end,
      case when r_undated >= 0.05 and r_approx < 0.015 then 'month'::date_precision
           when r_undated >= 0.05 and r_approx < 0.025 then 'year'::date_precision end,
      case when r_undated >= 0.05 and r_approx < 0.015 then date_trunc('month', taken)
           when r_undated >= 0.05 and r_approx < 0.025 then date_trunc('year', taken) end,
      case when r_undated >= 0.05 and r_approx < 0.015 then date_trunc('month', taken) + interval '1 month' - interval '1 ms'
           when r_undated >= 0.05 and r_approx < 0.025 then date_trunc('year', taken) + interval '1 year' - interval '1 ms' end,
      case when r_undated >= 0.05 and r_approx < 0.015 then to_char(taken, 'FMMonth YYYY')
           when r_undated >= 0.05 and r_approx < 0.025 then 'About ' || to_char(taken, 'YYYY') end,
      case when r_place < 0.05 then (${`{${PLACES.map((p) => `"${p}"`).join(',')}}`}::text[])[1 + n % ${PLACES.length}] end,
      now() - (n % 1000) * interval '1 minute'
    from seed`);
  log('inserted items');

  await db.execute(sql`
    insert into files (id, item_id, source_id, role, path, folder_id, size, mtime_ms, content_hash, format)
    select s.file_id, s.item_id, ${src}, 'primary',
      ${ROOT} || '/' || to_char(s.taken, 'YYYY/MM') || '/IMG_' || lpad(s.n::text, 6, '0') || '.jpg',
      f.id, 2500000 + (s.n % 1000) * 1000, extract(epoch from s.taken)::bigint * 1000,
      x.hash, x.format::image_format
    from seed s
    join seed_samples x on x.i = s.sample
    join folders f on f.source_id = ${src} and f.path = ${ROOT} || '/' || to_char(s.taken, 'YYYY/MM')`);
  await db.execute(sql`
    insert into extracted_metadata (file_id, taken_local, taken_offset_minutes, lat, lon, make, model, width, height)
    select s.file_id,
      case when s.r_undated >= 0.05 then s.taken end,
      case when s.r_undated >= 0.05 then 60 end,
      case when s.r_gps < 0.3 then 38.7 + (s.n % 100) / 50.0 end,
      case when s.r_gps < 0.3 then -9.1 + (s.n % 77) / 40.0 end,
      (array['Apple','Canon','Google','Sony'])[1 + s.n % 4],
      (array['iPhone 12','EOS R6','Pixel 8','A7 III'])[1 + s.n % 4],
      x.width, x.height
    from seed s join seed_samples x on x.i = s.sample`);
  log('inserted files and metadata');

  const tagIds = (
    await db.execute<{ id: string }>(sql`
      insert into tags (name) select unnest(${`{${TAGS.map((t) => `"${t}"`).join(',')}}`}::text[])
      on conflict do nothing returning id`)
  ).rows.map((r) => r.id);
  const allTags = (
    await db.execute<{ id: string }>(
      sql`select id from tags where lower(name) = any(${`{${TAGS.map((t) => `"${t}"`).join(',')}}`}::text[])`,
    )
  ).rows.map((r) => r.id);
  const personIds = (
    await db.execute<{ id: string }>(sql`
      insert into people (name) select unnest(${`{${PEOPLE.join(',')}}`}::text[])
      on conflict do nothing returning id`)
  ).rows.map((r) => r.id);
  const allPeople = (
    await db.execute<{ id: string }>(
      sql`select id from people where name = any(${`{${PEOPLE.join(',')}}`}::text[])`,
    )
  ).rows.map((r) => r.id);
  // About 40% of items get 1–3 tags; 20% get 1–2 people.
  await db.execute(sql`
    insert into item_tags (item_id, tag_id)
    select distinct s.item_id, (${`{${allTags.join(',')}}`}::uuid[])[1 + ((s.n * k) % ${allTags.length})]
    from seed s cross join generate_series(1, 3) k
    where s.n % 5 < 2 and (k = 1 or (k = 2 and s.n % 3 = 0) or (k = 3 and s.n % 7 = 0))
    on conflict do nothing`);
  await db.execute(sql`
    insert into item_people (item_id, person_id)
    select distinct s.item_id, (${`{${allPeople.join(',')}}`}::uuid[])[1 + ((s.n * k * 13) % ${allPeople.length})]
    from seed s cross join generate_series(1, 2) k
    where s.n % 5 = 0 and (k = 1 or s.n % 3 = 0)
    on conflict do nothing`);
  log(`tagged items (${allTags.length} tags, ${allPeople.length} people)`);

  // 60 albums of 20–2,000 consecutive photos (by date), in date order.
  const albumIds: string[] = [];
  const ordered = (
    await db.execute<{ item_id: string }>(sql`select item_id from seed order by taken`)
  ).rows;
  for (let a = 0; a < 60; a++) {
    const size = 20 + Math.floor(Math.pow(Math.random(), 2) * 1980);
    const start = Math.floor(Math.random() * Math.max(1, ordered.length - size));
    const members = ordered.slice(start, start + size).map((r) => r.item_id);
    const [album] = (
      await db.execute<{ id: string }>(sql`
        insert into albums (title, description) values (${`Album ${a + 1}: ${TAGS[a % TAGS.length]}`}, 'perf seed')
        returning id`)
    ).rows;
    albumIds.push(album!.id);
    const keys = generateNKeysBetween(null, null, members.length);
    await db.execute(sql`
      insert into album_items (album_id, item_id, position)
      select ${album!.id}, m, k from unnest(${`{${members.join(',')}}`}::uuid[], ${`{${keys.join(',')}}`}::text[]) as t(m, k)`);
  }
  log(`created ${albumIds.length} albums`);

  // Faces (ADR-0016, D16.2): one named group per seeded person and 30 unnamed groups, with
  // faces on 40 of the ~50 real photo contents the seed reuses. Each recognized content stands
  // for thousands of seeded items: harsher than a real library, where contents are distinct.
  const unit = (k: number) =>
    `[${Array.from({ length: 128 }, (_, i) => (i === k % 128 ? 1 : 0.01)).join(',')}]`;
  const faceGroups: string[] = [];
  for (let g = 0; g < allPeople.length + 30; g++) {
    const [row] = (
      await db.execute<{ id: string }>(sql`
        insert into face_groups (person_id, centroid, face_count)
        values (${g < allPeople.length ? allPeople[g]! : null}, ${unit(g)}::vector, 0) returning id`)
    ).rows;
    faceGroups.push(row!.id);
  }
  const sampleHashes = samples.map((x) => x.hash);
  for (let i = 0; i < Math.min(40, sampleHashes.length); i++) {
    for (let k = 0; k < 1 + (i % 2); k++) {
      const g = (i * 7 + k * 13) % faceGroups.length;
      await db.execute(sql`
        insert into faces (content_hash, x, y, w, h, score, embedding, group_id)
        values (${sampleHashes[i]!}, ${0.1 + k * 0.4}, 0.2, 0.25, 0.3, 0.9, ${unit(g)}::vector, ${faceGroups[g]!})`);
    }
  }
  await db.execute(sql`
    insert into face_scans (content_hash, model, faces)
    select h, 'perf-seed', 1 from unnest(${`{${sampleHashes.join(',')}}`}::text[]) h
    on conflict do nothing`);
  await db.execute(sql`
    update face_groups g set face_count = (select count(*) from faces f where f.group_id = g.id)
    where g.id = any(${`{${faceGroups.join(',')}}`}::uuid[])`);
  log(`seeded faces (${faceGroups.length} groups)`);

  await db.execute(sql`insert into app_meta (key, value) values (${META_KEY},
    ${JSON.stringify({ count, tags: tagIds, people: personIds, albums: albumIds, faceGroups })}::jsonb)`);

  const ids = (await db.execute<{ item_id: string }>(sql`select item_id from seed`)).rows.map(
    (r) => r.item_id,
  );
  // The worker may be updating the same items (seeded photos share 50 real files): a
  // deadlock victim retries.
  await retryDeadlock(() => refreshEffective(db, ids, 'UTC'));
  log('computed effective dates and places');
  for (let i = 0; i < ids.length; i += 10_000)
    await retryDeadlock(() => refreshSearchText(db, ids.slice(i, i + 10_000)));
  log('built search text');
  // Image embeddings (ADR-0016, D16.4): random vectors, enough to time ranked searches.
  for (let i = 0; i < ids.length; i += 10_000) {
    await db.execute(sql`
      insert into image_embeddings (content_hash, embedding, model)
      select f.content_hash,
        (select array_agg(random() - 0.5) from generate_series(1, 512) g where f.content_hash is not null)::halfvec,
        ${CLIP_MODEL}
      from files f
      where f.item_id = any(${`{${ids.slice(i, i + 10_000).join(',')}}`}::uuid[]) and f.role = 'primary'
      on conflict do nothing`);
  }
  log('seeded image embeddings');
  // Only the table owner can analyze: skipped quietly when that connection isn't configured.
  if (process.env.DATABASE_ADMIN_URL) {
    const admin = createDb(process.env.DATABASE_ADMIN_URL);
    await admin.db.execute(
      // Every table the seed writes: stale statistics on any of them (folders went from 3 rows to
      // 300) can make the first edits after seeding pick a nested loop and run 3x slower.
      sql`analyze items, files, folders, extracted_metadata, tags, people, item_tags, item_people, albums, album_items, image_embeddings, faces, face_groups, face_scans`,
    );
    await admin.pool.end();
  }
  log('done');
}

try {
  await removeSeed(db);
  if (!reset) await seed(db);
} finally {
  await pool.end();
}
