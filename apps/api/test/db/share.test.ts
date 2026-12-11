import { sql } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createSessionStore } from '../../src/auth/sessions.ts';
import { createDb } from '../../src/db/client.ts';
import { createAlbumsService } from '../../src/library/albums.ts';
import { createBrowseApi } from '../../src/library/browse.ts';
import { createCurationApi } from '../../src/library/curation.ts';
import { createMetadataReader } from '../../src/library/extract.ts';
import {
  createInviteService,
  findInviteByCode,
  formatCode,
  normalizeCode,
} from '../../src/sharing/invites.ts';
import { buildTestApp } from '../helpers.ts';
import { TEST_ACCOUNT_ID } from './ids.ts';
import { libraryFixture } from './library-fixture.ts';

const { db, pool } = createDb(inject('testDatabaseUrl'));
const metadata = createMetadataReader(2);
const lib = libraryFixture(db, metadata);
const curation = createCurationApi(db, 'UTC');
const albums = createAlbumsService(db);

afterAll(async () => {
  await metadata.close();
  await pool.end();
});
beforeEach(async () => {
  await lib.setup();
  await db.execute(
    sql`truncate albums, album_items, invites, invite_albums, sessions, tags, item_tags, people, item_people, edit_operations, edit_changes, settings cascade`,
  );
});
afterEach(() => lib.teardown());

const H = { origin: 'http://localhost', host: 'localhost' };

async function setup(enabled = true) {
  await lib.photo('a.jpg', 1, { taken: '2024:06:01 10:00:00', gps: true, model: 'iPhone 15' });
  await lib.photo('b.jpg', 2, { taken: '2024:06:02 10:00:00' });
  await lib.photo('c.jpg', 3, { taken: '2024:06:03 10:00:00' });
  await lib.photo('d.jpg', 4, { taken: '2024:06:04 10:00:00' });
  await lib.scan();
  await lib.thumbnails();
  const [a, b, c, d] = await Promise.all(['a', 'b', 'c', 'd'].map((n) => lib.itemAt(`${n}.jpg`)));
  const shared = await albums.create({ title: 'Family' });
  const secret = await albums.create({ title: 'Private' });
  await curation.edits.apply({ ids: [a!, b!, c!] }, { addToAlbum: shared.id });
  await curation.edits.apply({ ids: [d!] }, { addToAlbum: secret.id });
  await curation.edits.apply(
    { ids: [a!] },
    {
      set: {
        title: 'Beach day',
        caption: 'Hi',
        location: { lat: 1, lon: 2, place: 'Secret Cove' },
      },
      addTags: ['private-tag'],
      addPeople: ['Anna'],
    },
  );
  await curation.edits.apply({ ids: [b!] }, { set: { rejected: true } });
  await curation.edits.apply({ ids: [c!] }, { trash: true });

  const sessions = createSessionStore(db);
  const browse = createBrowseApi(db, lib.originals, lib.blob);
  const invites = createInviteService(db);
  const { app, signInAs } = await buildTestApp({
    sessions: sessions as never,
    browse,
    curation,
    organize: { albums, folders: null as never },
    share: {
      enabled,
      invites,
      sessions,
      browse,
      redeem: async (code) => {
        const found = await findInviteByCode(pool, code);
        if (found) await invites.touch(found.id);
        return found;
      },
    },
  });
  const { cookie: ownerCookie } = await signInAs('editor', { accountId: TEST_ACCOUNT_ID });
  const asOwner = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie: ownerCookie, ...H } });
  const redeem = async (code: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/public/s/redeem',
      payload: { code },
      headers: H,
    });
    const c = res.cookies.find((x) => x.name === 'photos_viewer');
    return { res, cookie: c ? `photos_viewer=${c.value}` : '' };
  };
  const asViewer = (cookie: string, url: string) => app.inject({ url, headers: { cookie } });
  return {
    app,
    a: a!,
    b: b!,
    c: c!,
    d: d!,
    shared,
    secret,
    asOwner,
    redeem,
    asViewer,
    ownerCookie,
  };
}

describe('invite codes (ADR-0009 D9.3–D9.5)', () => {
  it('codes are typeable: case, dashes and look-alikes are ignored', () => {
    expect(normalizeCode('abcd-efgh-jk1o')).toBe('ABCDEFGHJK10');
    expect(normalizeCode(' i l o ')).toBe('110');
    expect(formatCode('ABCDEFGHJKMN')).toBe('ABCD-EFGH-JKMN');
  });

  it('create → redeem by code → see only granted, visible photos and allowed fields', async () => {
    const s = await setup();
    const created = await s.asOwner('POST', '/api/invites', {
      label: 'Mom',
      albumIds: [s.shared.id],
    });
    expect(created.statusCode).toBe(201);
    const { code, link, invite } = created.json();
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(link).toBe(`/s/i/${code}`);
    expect(invite).toMatchObject({ label: 'Mom', albums: [{ id: s.shared.id, title: 'Family' }] });
    // Only the hash is stored.
    const stored = await db.execute<{ code_hash: string }>(sql`select code_hash from invites`);
    expect(stored.rows[0]!.code_hash).not.toContain(code.replace(/-/g, ''));

    // Photo analysis and a recognized person on the shared photo (ADR-0015, ADR-0016): share
    // viewers see neither (D16.2), only the curated People.
    await db.execute(sql`
      with a as (select f.library_id, f.content_hash from files f where f.path = 'a.jpg'),
      r as (insert into analysis_results (library_id, content_hash, status, model, description, ocr_text, categories)
        select library_id, content_hash, 'done', 'test', 'Secret described scene', 'OCR SECRET', '{Food}' from a),
      t as (insert into analysis_tags (library_id, content_hash, tag) select library_id, content_hash, 'ai-secret-tag' from a),
      p as (insert into people (library_id, name) select library_id, 'Recognized Bob' from a returning id, library_id),
      g as (insert into face_groups (library_id, person_id, centroid, face_count)
        select p.library_id, p.id, (select array_agg(case when i = 1 then 1 else 0 end)::vector(128) from generate_series(1, 128) i), 1 from p
        returning id, library_id)
      insert into faces (library_id, content_hash, x, y, w, h, score, embedding, group_id)
      select g.library_id, a.content_hash, 0.1, 0.1, 0.3, 0.3, 0.9,
        (select array_agg(case when i = 1 then 1 else 0 end)::vector(128) from generate_series(1, 128) i), g.id
      from g, a`);
    await db.execute(sql`update items i set search_text = s.text
      from photos_search_texts(array(select id from items)) s where i.id = s.id`);

    expect((await s.redeem('WRONG-CODE-XXXX')).res.statusCode).toBe(404);
    const { res, cookie } = await s.redeem(code.toLowerCase().replace(/-/g, ' '));
    expect(res.statusCode).toBe(200);
    expect(cookie).toMatch(/^photos_viewer=/);

    const list = (await s.asViewer(cookie, '/api/public/s/albums')).json();
    expect(list.albums).toEqual([
      {
        id: s.shared.id,
        title: 'Family',
        description: null,
        count: 1,
        coverHash: expect.any(String),
      },
    ]);

    const album = (await s.asViewer(cookie, `/api/public/s/albums/${s.shared.id}`)).json();
    // Rejected b and trashed c are excluded.
    expect(album.photos.map((p: { id: string }) => p.id)).toEqual([s.a]);
    const photo = album.photos[0];
    expect(Object.keys(photo).sort()).toEqual(
      [
        'caption',
        'dateLabel',
        'hash',
        'height',
        'id',
        'localDate',
        'people',
        'precision',
        'title',
        'width',
      ].sort(),
    );
    expect(photo).toMatchObject({
      title: 'Beach day',
      caption: 'Hi',
      people: ['Anna'],
      localDate: '2024-06-01',
    });
    const body = JSON.stringify(album);
    for (const forbidden of [
      'private-tag',
      'Secret Cove',
      'iPhone',
      'a.jpg',
      'path',
      'lat',
      'tags',
      'Secret described',
      'OCR SECRET',
      'ai-secret-tag',
      'Food',
      'Recognized Bob',
      'faces',
    ])
      expect(body).not.toContain(forbidden);

    // Not granted: the other album and its images.
    expect((await s.asViewer(cookie, `/api/public/s/albums/${s.secret.id}`)).statusCode).toBe(404);
    const dHash = (
      await db.execute<{ h: string }>(
        sql`select f.content_hash h from files f where f.path = 'd.jpg'`,
      )
    ).rows[0]!.h;
    expect((await s.asViewer(cookie, `/api/public/s/media/${dHash}/preview`)).statusCode).toBe(404);
    const bHash = (
      await db.execute<{ h: string }>(
        sql`select f.content_hash h from files f where f.path = 'b.jpg'`,
      )
    ).rows[0]!.h;
    expect((await s.asViewer(cookie, `/api/public/s/media/${bHash}/thumb`)).statusCode).toBe(404); // rejected

    // A granted preview: inline, WebP, no EXIF.
    const img = await s.asViewer(cookie, `/api/public/s/media/${photo.hash}/preview`);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/webp');
    expect(img.headers['content-disposition']).toBe('inline');
    const meta = await sharp(img.rawPayload).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
  });

  it('viewers can’t reach owner routes, and owners don’t get in as viewers', async () => {
    const s = await setup();
    const { code } = (
      await s.asOwner('POST', '/api/invites', { label: 'X', albumIds: [s.shared.id] })
    ).json();
    const { cookie } = await s.redeem(code);
    for (const url of [
      '/api/counts',
      '/api/albums',
      '/api/invites',
      '/api/me',
      `/api/items/${s.a}`,
      '/api/missing',
    ]) {
      expect((await s.asViewer(cookie, url)).statusCode, url).toBe(401);
    }
    // The viewer token in the owner cookie slot is refused too.
    const token = cookie.split('=')[1];
    expect(
      (await s.app.inject({ url: '/api/counts', headers: { cookie: `photos_session=${token}` } }))
        .statusCode,
    ).toBe(401);
    // The owner's session doesn't open viewer routes.
    expect((await s.asViewer(s.ownerCookie, '/api/public/s/albums')).statusCode).toBe(401);
  });

  it('deleting an invite shuts the viewer out on the next request; editing albums takes effect', async () => {
    const s = await setup();
    const { code, invite } = (
      await s.asOwner('POST', '/api/invites', { label: 'X', albumIds: [s.shared.id] })
    ).json();
    const { cookie } = await s.redeem(code);
    expect((await s.asViewer(cookie, '/api/public/s/albums')).statusCode).toBe(200);

    const patched = await s.asOwner('PATCH', `/api/invites/${invite.id}`, {
      albumIds: [s.secret.id],
    });
    expect(patched.json().albums.map((a: { title: string }) => a.title)).toEqual(['Private']);
    expect((await s.asViewer(cookie, `/api/public/s/albums/${s.shared.id}`)).statusCode).toBe(404);

    expect((await s.asOwner('DELETE', `/api/invites/${invite.id}`)).statusCode).toBe(204);
    const after = await s.asViewer(cookie, '/api/public/s/albums');
    expect(after.statusCode).toBe(401);
    expect(after.json().error).toBe('invite_ended');
    expect((await s.app.inject({ url: '/api/public/s/albums' })).json().error).toBe('no_invite');
    const viewers = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from sessions where kind = 'viewer'`,
    );
    expect(viewers.rows[0]!.n).toBe(0);
    expect((await s.redeem(code)).res.statusCode).toBe(404);
  });

  it('an expired code is refused, and expiry ends existing sessions', async () => {
    const s = await setup();
    const soon = new Date(Date.now() + 60_000).toISOString();
    const { code, invite } = (
      await s.asOwner('POST', '/api/invites', {
        label: 'X',
        albumIds: [s.shared.id],
        expiresAt: soon,
      })
    ).json();
    const { cookie } = await s.redeem(code);
    expect((await s.asViewer(cookie, '/api/public/s/albums')).statusCode).toBe(200);
    await db.execute(
      sql`update invites set expires_at = now() - interval '1 second' where id = ${invite.id}`,
    );
    expect((await s.asViewer(cookie, '/api/public/s/albums')).statusCode).toBe(401);
    expect((await s.redeem(code)).res.statusCode).toBe(404);
    expect((await s.asOwner('GET', '/api/invites')).json().invites[0].expired).toBe(true);
    expect(
      (
        await s.asOwner('POST', '/api/invites', {
          label: 'Y',
          albumIds: [s.shared.id],
          expiresAt: '2000-01-01T00:00:00Z',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('typed codes are rate-limited per IP', async () => {
    const s = await setup();
    const codes = await Promise.all(Array.from({ length: 11 }, () => s.redeem('AAAA-BBBB-CCCC')));
    expect(codes.slice(0, 10).every((r) => r.res.statusCode === 404)).toBe(true);
    expect(codes[10]!.res.statusCode).toBe(429);
  });

  it('with sharing off, the public share API does not exist', async () => {
    const s = await setup(false);
    for (const [method, url] of [
      ['POST', '/api/public/s/redeem'],
      ['GET', '/api/public/s/albums'],
      ['GET', `/api/public/s/albums/${s.shared.id}`],
    ] as const) {
      expect(
        (
          await s.app.inject({
            method,
            url,
            payload: method === 'POST' ? { code: 'x' } : undefined,
            headers: H,
          })
        ).statusCode,
      ).toBe(404);
    }
    expect((await s.asOwner('GET', '/api/invites')).json().enabled).toBe(false);
  });
});
