import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createSessionStore } from '../../src/auth/sessions.ts';
import { ROUTE_ROLES } from '../../src/auth/route-roles.ts';
import { loadConfig } from '../../src/config.ts';
import { createDb } from '../../src/db/client.ts';
import { scopedDb, withAccount, withLibrary } from '../../src/db/scope.ts';
import { createDevicePasswordService } from '../../src/devices/device-passwords.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import { buildServerApp } from '../../src/server-app.ts';
import { createInviteService } from '../../src/sharing/invites.ts';
import { fakeOidc } from '../helpers.ts';
import { libraryFixture } from './library-fixture.ts';
import { testS3 } from './storage.ts';

/**
 * Cross-library audit (ADR-0010, D10.5; plan chunk 19), against the API as it runs
 * (buildServerApp): signed in as a member of library A only, every library route is sent
 * library B's ids. No response or log line may mention B, and nothing in B may change. The
 * share-code viewer, WebDAV and device password paths are checked the same way.
 */
const ownerUrl = inject('testDatabaseUrl');
const appUrl = inject('appTestDatabaseUrl');
const owner = createDb(ownerUrl);
const appDb = createDb(appUrl);
const lib = scopedDb();
const metadata = createMetadataReader(2);
const A = randomUUID();
const B = randomUUID();
const alex = randomUUID(); // admin of A only
const yuki = randomUUID(); // admin of B only
const fixture = libraryFixture(lib, metadata);

const s3 = testS3().main;
const config = loadConfig({
  ...process.env,
  DATABASE_URL: appUrl,
  DATABASE_ADMIN_URL: ownerUrl,
  OIDC_ISSUER: 'https://idp.test/',
  OIDC_CLIENT_ID: 'audit',
  OIDC_CLIENT_SECRET: 'audit-secret',
  PUBLIC_URL: 'http://localhost',
  SHARING_ENABLED: 'true',
  PHOTOS_SOURCE_DIR: os.tmpdir(),
  S3_ENDPOINT: s3.endpoint ?? '',
  S3_REGION: s3.region,
  S3_BUCKET: s3.bucket,
  S3_ACCESS_KEY_ID: s3.accessKeyId,
  S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
  S3_FORCE_PATH_STYLE: String(s3.forcePathStyle),
  LOG_LEVEL: 'info',
});

const logs: string[] = [];
const logStream = new Writable({
  write(chunk, _enc, cb) {
    logs.push(String(chunk));
    cb();
  },
});
const app = await buildServerApp(
  config,
  {
    db: appDb.db,
    pool: appDb.pool,
    boss: { send: async () => null, insert: async () => {} } as never,
  },
  { oidc: fakeOidc(), logger: { level: 'info', stream: logStream } },
);

/** Everything about B that must never show up in A's responses or logs. */
const secrets: Record<string, string> = {};
let cookie = '';
// Writes must come from the app's own origin (the CSRF check compares Origin with Host).
const H = { host: 'localhost', origin: 'http://localhost' };

/** B's curated data, to prove the walk changed nothing. */
const fingerprintB = async () =>
  (
    await owner.db.execute<{ f: string }>(sql`
      select md5(concat_ws('|',
        (select string_agg(concat_ws(',', id, title, caption, favorite, rejected, inbox, trashed_at, cur_place), ';' order by id) from items where library_id = ${B}),
        (select string_agg(concat_ws(',', id, title, description, cover_item_id), ';' order by id) from albums where library_id = ${B}),
        (select string_agg(concat_ws(',', album_id, item_id, position), ';' order by album_id, item_id) from album_items where library_id = ${B}),
        (select string_agg(concat_ws(',', item_id, tag_id), ';' order by item_id, tag_id) from item_tags where library_id = ${B}),
        (select string_agg(concat_ws(',', id, name), ';' order by id) from tags where library_id = ${B}),
        (select string_agg(concat_ws(',', id, label, expires_at), ';' order by id) from invites where library_id = ${B}),
        (select string_agg(concat_ws(',', id, role, revoked_at, uses), ';' order by id) from library_invites where library_id = ${B}),
        (select string_agg(concat_ws(',', account_id, role), ';' order by account_id) from memberships where library_id = ${B}),
        (select string_agg(concat_ws(',', id, status), ';' order by id) from uploads where library_id = ${B}),
        (select string_agg(concat_ws(',', id, undo_of), ';' order by id) from edit_operations where library_id = ${B}),
        (select string_agg(concat_ws(',', key, value), ';' order by key) from settings where library_id = ${B}),
        (select string_agg(concat_ws(',', id, revoked_at), ';' order by id) from device_passwords where library_id = ${B}),
        (select string_agg(concat_ws(',', id, missing_since), ';' order by id) from files where library_id = ${B}),
        (select string_agg(concat_ws(',', content_hash, status, description, stale), ';' order by content_hash) from analysis_results where library_id = ${B}),
        (select string_agg(concat_ws(',', content_hash, tag, hidden_at), ';' order by tag) from analysis_tags where library_id = ${B}),
        (select string_agg(concat_ws(',', id, person_id, hidden, face_count), ';' order by id) from face_groups where library_id = ${B}),
        (select string_agg(concat_ws(',', id, group_id, removed, pinned), ';' order by id) from faces where library_id = ${B}),
        (select string_agg(concat_ws(',', id, name), ';' order by id) from people where library_id = ${B})
      )) as f`)
  ).rows[0]!.f;

function leaks(text: string): string[] {
  return Object.entries(secrets)
    .filter(([, v]) => text.includes(v))
    .map(([k]) => k);
}

beforeAll(async () => {
  await owner.db.execute(sql`insert into accounts (id, email, name) values
    (${alex}, 'alex-a@example.com', 'Alex'), (${yuki}, 'yuki-bsecret@example.com', 'Yuki Bsecret')`);
  await owner.db
    .execute(sql`insert into libraries (id, name, status, approved_at, created_by_account_id) values
    (${A}, 'Audit A', 'approved', now(), ${alex}), (${B}, 'Bsecret library', 'approved', now(), ${yuki})`);
  await owner.db.execute(sql`insert into memberships (library_id, account_id, role) values
    (${A}, ${alex}, 'admin'), (${B}, ${yuki}, 'admin')`);
  await owner.db.execute(sql`insert into sources (library_id, kind, name) values
    (${A}, 'upload', 'Uploads'), (${B}, 'upload', 'Uploads')`);

  // B: a scanned photo in a folder, an album, a tag, an edit, invites, an upload, a device.
  await fixture.attachFolder(owner.db, B);
  await fixture.photo('bsecret-dir/bsecret-photo.jpg', 4242);
  await withLibrary(appDb.pool, B, yuki, () => fixture.scan());
  const inB = <T>(fn: () => Promise<T>) => withLibrary(appDb.pool, B, yuki, fn);
  const item = (
    await inB(() =>
      lib.execute<{ id: string; hash: string; file: string; folder: string }>(
        sql`select i.id, f.content_hash as hash, f.id as file, f.folder_id as folder
        from items i join files f on f.id = i.primary_file_id`,
      ),
    )
  ).rows[0]!;
  const album = (
    await owner.db.execute<{ id: string }>(
      sql`insert into albums (library_id, title, description) values (${B}, 'Bsecret album', 'Bsecret description') returning id`,
    )
  ).rows[0]!;
  await owner.db.execute(
    sql`insert into album_items (library_id, album_id, item_id, position) values (${B}, ${album.id}, ${item.id}, 1)`,
  );
  const tag = (
    await owner.db.execute<{ id: string }>(
      sql`insert into tags (library_id, name) values (${B}, 'bsecret-tag') returning id`,
    )
  ).rows[0]!;
  await owner.db.execute(
    sql`insert into item_tags (library_id, item_id, tag_id) values (${B}, ${item.id}, ${tag.id})`,
  );
  const op = (
    await owner.db.execute<{ id: string }>(
      sql`insert into edit_operations (library_id, kind, summary, item_count, account_id)
        values (${B}, 'edit', 'Bsecret edit', 1, ${yuki}) returning id`,
    )
  ).rows[0]!;
  const share = await inB(() =>
    createInviteService(lib).create({ label: 'Bsecret viewer', albumIds: [album.id] } as never),
  );
  const libInvite = (
    await owner.db.execute<{ id: string }>(
      sql`insert into library_invites (library_id, role, code_hash, expires_at, created_by)
        values (${B}, 'editor', ${`bsecret-${randomUUID()}`}, now() + interval '1 day', ${yuki}) returning id`,
    )
  ).rows[0]!;
  const upSrc = (
    await owner.db.execute<{ id: string }>(
      sql`select id from sources where library_id = ${B} and kind = 'upload'`,
    )
  ).rows[0]!;
  const upload = (
    await owner.db.execute<{ id: string }>(
      sql`insert into uploads (library_id, source_id, path, content_hash, size, format, kind, status)
        values (${B}, ${upSrc.id}, 'Bsecret-phone/bsecret-upload.jpg', ${'b'.repeat(64)}, 10, 'jpeg', 'photo', 'failed') returning id`,
    )
  ).rows[0]!;
  const device = await withAccount(appDb.pool, yuki, () =>
    createDevicePasswordService(lib).create({ label: 'Bsecret phone', libraryId: B }),
  );

  // B's photo analysis, image embedding, a named face group and a cached sentence (chunks 20–25).
  await owner.db
    .execute(sql`insert into analysis_results (library_id, content_hash, status, model, description, ocr_text, categories)
    values (${B}, ${item.hash}, 'done', 'audit', 'Bsecret described scene', 'BSECRET OCR', '{Food}')`);
  await owner.db.execute(
    sql`insert into analysis_tags (library_id, content_hash, tag) values (${B}, ${item.hash}, 'bsecret-suggested')`,
  );
  await owner.db
    .execute(sql`insert into image_embeddings (library_id, content_hash, embedding, model)
    values (${B}, ${item.hash}, (select array_agg(0.01)::halfvec(512) from generate_series(1, 512)), 'audit')`);
  const person = (
    await owner.db.execute<{ id: string }>(
      sql`insert into people (library_id, name) values (${B}, 'Bsecret Person') returning id`,
    )
  ).rows[0]!;
  const unit = `[${Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : 0)).join(',')}]`;
  const group = (
    await owner.db.execute<{
      id: string;
    }>(sql`insert into face_groups (library_id, person_id, centroid, face_count)
      values (${B}, ${person.id}, ${unit}::vector, 1) returning id`)
  ).rows[0]!;
  const face = (
    await owner.db.execute<{
      id: string;
    }>(sql`insert into faces (library_id, content_hash, x, y, w, h, score, embedding, group_id)
      values (${B}, ${item.hash}, 0.1, 0.1, 0.3, 0.3, 0.9, ${unit}::vector, ${group.id}) returning id`)
  ).rows[0]!;
  await owner.db.execute(
    sql`insert into face_scans (library_id, content_hash, model, faces) values (${B}, ${item.hash}, 'audit', 1)`,
  );
  await owner.db.execute(
    sql`insert into settings (library_id, key, value) values (${B}, 'facesEnabled', 'true'::jsonb)`,
  );
  await owner.db.execute(sql`insert into query_interpretations (library_id, key, model, query)
    values (${B}, 'bsecret-key', 'audit', 'shows:"bsecret sentence"')`);

  Object.assign(secrets, {
    person: person.id,
    personName: 'Bsecret Person',
    faceGroup: group.id,
    face: face.id,
    aiDescription: 'Bsecret described',
    aiTag: 'bsecret-suggested',
    ocr: 'BSECRET OCR',
    sentence: 'bsecret sentence',
    libraryId: B,
    libraryName: 'Bsecret',
    accountId: yuki,
    email: 'yuki-bsecret',
    item: item.id,
    file: item.file,
    folder: item.folder,
    hash: item.hash,
    album: album.id,
    albumTitle: 'Bsecret album',
    tag: tag.id,
    tagName: 'bsecret-tag',
    op: op.id,
    shareInvite: share.invite.id,
    libraryInvite: libInvite.id,
    upload: upload.id,
    uploadPath: 'bsecret-upload',
    device: device!.id,
    path: 'bsecret-dir',
  });

  const { token } = await createSessionStore(appDb.db).create({ accountId: alex });
  cookie = `photos_session=${token}`;
});

afterAll(async () => {
  await owner.db.execute(sql`delete from libraries where id in (${A}, ${B})`);
  await owner.db.execute(sql`delete from accounts where id in (${alex}, ${yuki})`);
  await fixture.teardown();
  await app.close();
  await owner.pool.end();
  await appDb.pool.end();
});

/** A body naming B's ids everywhere a route might look for them. */
const body = () => {
  const ids = [secrets.item, secrets.album, secrets.op];
  return {
    ids,
    itemIds: ids,
    selection: { ids: [secrets.item] },
    albumId: secrets.album,
    albumIds: [secrets.album],
    itemId: secrets.item,
    coverItemId: secrets.item,
    afterItemId: secrets.item,
    addToAlbum: secrets.album,
    removeFromAlbum: secrets.album,
    moveInAlbum: { albumId: secrets.album, itemId: secrets.item, afterItemId: null },
    id: secrets.upload,
    accountId: secrets.accountId,
    role: 'viewer',
    label: 'audit',
    title: 'audit',
    hashes: [secrets.hash],
    into: secrets.faceGroup,
    groupId: secrets.faceGroup,
    a: secrets.faceGroup,
    b: secrets.face,
    name: 'audit',
    hidden: true,
    tag: 'audit-tag',
    text: 'photos with someone today',
  };
};

describe('cross-library audit (D10.5)', () => {
  it('every library route, given B’s ids, answers without B and changes nothing in B', async () => {
    const before = await fingerprintB();
    const results: { route: string; status: number; leaked: string[]; body: string }[] = [];
    const routes = Object.keys(ROUTE_ROLES)
      .filter((r) => r.includes(':libraryId'))
      // Leaving would end the session's access to A, hiding the rest of the walk.
      .filter((r) => r !== 'POST /api/libraries/:libraryId/leave');
    for (const route of routes) {
      const [method, pattern] = route.split(' ') as [string, string];
      const idChoices = pattern.includes(':id')
        ? [
            secrets.item,
            secrets.album,
            secrets.op,
            secrets.shareInvite,
            secrets.libraryInvite,
            secrets.upload,
            secrets.folder,
            secrets.tag,
            secrets.faceGroup,
            secrets.face,
            secrets.person,
          ]
        : [''];
      for (const id of idChoices) {
        const url = pattern
          .replace(':libraryId', A)
          .replace(':id', id!)
          .replace(':hash', secrets.hash!)
          .replace(':kind', 'thumb')
          .replace(':view', 'timeline')
          .replace(':accountId', secrets.accountId!);
        const res = await app.inject({
          method: method as 'GET',
          url,
          headers: { cookie, ...H },
          ...(method === 'GET' || method === 'DELETE' ? {} : { payload: body() }),
        });
        results.push({
          route: `${method} ${url.replace(A, 'A')}`,
          status: res.statusCode,
          leaked: leaks(res.body),
          body: res.body.slice(0, 200),
        });
      }
    }
    // Every request reached its route: none were turned away before the handler ran.
    expect(results.filter((r) => r.status === 401 || r.body.includes('bad_origin'))).toEqual([]);
    expect(results.filter((r) => r.leaked.length)).toEqual([]);
    expect(results.filter((r) => r.status >= 500)).toEqual([]);
    expect(await fingerprintB()).toBe(before);

    // B itself, its id in the URL: not found, like a library that doesn't exist.
    const direct = await app.inject({
      url: `/api/libraries/${B}/counts`,
      headers: { cookie, ...H },
    });
    expect(direct.statusCode).toBe(404);
    expect(leaks(direct.body)).toEqual([]);
  });

  it('GET routes naming one of B’s things by id answer 404', async () => {
    const gets = Object.keys(ROUTE_ROLES).filter(
      (r) => r.startsWith('GET ') && r.includes(':libraryId') && /:(id|hash)\b/.test(r),
    );
    const found: string[] = [];
    for (const route of gets) {
      for (const id of [
        secrets.item,
        secrets.album,
        secrets.shareInvite,
        secrets.folder,
        secrets.face,
        secrets.faceGroup,
      ]) {
        const url = route
          .slice(4)
          .replace(':libraryId', A)
          .replace(':id', id!)
          .replace(':hash', secrets.hash!)
          .replace(':kind', 'thumb');
        const res = await app.inject({ url, headers: { cookie, ...H } });
        if (res.statusCode !== 404)
          found.push(
            `${route} ${id === secrets.item ? 'item' : id === secrets.album ? 'album' : id === secrets.folder ? 'folder' : 'invite'} → ${res.statusCode}`,
          );
      }
    }
    expect(found).toEqual([]);
  });

  it('a share viewer of A can’t fetch B’s previews by hash', async () => {
    // An invite in A for an empty album; the viewer asks for B's photo.
    const album = (
      await owner.db.execute<{ id: string }>(
        sql`insert into albums (library_id, title) values (${A}, 'A album') returning id`,
      )
    ).rows[0]!;
    const created = await withLibrary(appDb.pool, A, alex, () =>
      createInviteService(lib).create({ label: 'A viewer', albumIds: [album.id] } as never),
    );
    const redeem = await app.inject({
      method: 'POST',
      url: '/api/public/s/redeem',
      payload: { code: created.code },
      headers: H,
    });
    expect(redeem.statusCode).toBe(200);
    const viewer = String(redeem.headers['set-cookie']).split(';')[0]!;
    for (const kind of ['thumb', 'preview']) {
      const res = await app.inject({
        url: `/api/public/s/media/${secrets.hash}/${kind}`,
        headers: { cookie: viewer },
      });
      expect(res.statusCode).toBe(404);
    }
    const albums = await app.inject({
      url: `/api/public/s/albums/${secrets.album}`,
      headers: { cookie: viewer },
    });
    expect(albums.statusCode).toBe(404);
    expect(leaks(albums.body)).toEqual([]);
  });

  it('device passwords and WebDAV stay in their own account and library', async () => {
    const mine = await withAccount(appDb.pool, alex, () =>
      createDevicePasswordService(lib).create({ label: 'A phone', libraryId: A }),
    );
    // Alex can't see, revoke or create one for B.
    const list = await app.inject({ url: '/api/device-passwords', headers: { cookie, ...H } });
    expect(leaks(list.body)).toEqual([]);
    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/device-passwords/${secrets.device}`,
      headers: { cookie, ...H },
    });
    expect(revoke.statusCode).toBe(404);
    const create = await app.inject({
      method: 'POST',
      url: '/api/device-passwords',
      payload: { label: 'sneaky', libraryId: B },
      headers: { cookie, ...H },
    });
    expect(create.statusCode).toBe(403);
    // A's device lists only A's uploads.
    const auth = `Basic ${Buffer.from(`${mine!.id}:${mine!.password}`).toString('base64')}`;
    for (const url of ['/dav/', '/dav/Bsecret-phone/', `/dav/${encodeURIComponent('..')}/`]) {
      const res = await app.inject({
        method: 'PROPFIND' as 'GET',
        url,
        headers: { authorization: auth, depth: '1' },
      });
      expect(leaks(res.body)).toEqual([]);
    }
  });

  it('logs at info mention nothing of B beyond the ids the requests themselves sent', () => {
    expect(logs.length).toBeGreaterThan(0);
    // Request logs echo the URL, which the audit filled with B's ids; B's names, emails,
    // titles and paths were never sent, so they must not appear.
    const unsent = ['libraryName', 'email', 'albumTitle', 'tagName', 'path', 'uploadPath'];
    // The request URL is the requester's own input (the WebDAV probe names B's folder).
    const withoutUrl = (l: string) => {
      try {
        const o = JSON.parse(l) as { req?: { url?: string } };
        if (o.req) delete o.req.url;
        return JSON.stringify(o);
      } catch {
        return l;
      }
    };
    const leaked = logs
      .map((l) => ({ l, k: leaks(withoutUrl(l)).filter((k) => unsent.includes(k)) }))
      .filter((x) => x.k.length)
      .map((x) => `${x.k}: ${x.l.slice(0, 200)}`);
    expect(leaked).toEqual([]);
  });
});

describe('owner connection', () => {
  it('only server commands, migrations, backups and the worker use DATABASE_ADMIN_URL', async () => {
    const src = path.join(import.meta.dirname, '../../src');
    const files = (await readdir(src, { recursive: true })).filter((f) => f.endsWith('.ts'));
    const users: string[] = [];
    for (const f of files) {
      const text = await readFile(path.join(src, f), 'utf8');
      if (/adminDatabaseUrl\(|DATABASE_ADMIN_URL/.test(text))
        users.push(f.split(path.sep).join('/'));
    }
    const allowed = (f: string) =>
      f === 'config.ts' ||
      f === 'cli.ts' ||
      f === 'worker.ts' ||
      f === 'migrate.ts' ||
      f.startsWith('backups/');
    expect(users.filter((f) => !allowed(f))).toEqual([]);
  });
});
