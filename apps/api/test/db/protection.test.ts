import { createHash, randomUUID } from 'node:crypto';
import { PutBucketVersioningCommand } from '@aws-sdk/client-s3';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  checkBackups,
  copyOriginals,
  missingOriginals,
  protectOriginals,
  raiseProblem,
  resolveProblem,
} from '../../src/backups/protection.ts';
import { createDb } from '../../src/db/client.ts';
import { createBlobStore, initBuckets, keys, s3Client } from '../../src/storage/blob-store.ts';
import { s3OriginalStore } from '../../src/storage/original-store.ts';
import { TEST_LIBRARY_ID } from './ids.ts';
import { testS3 } from './storage.ts';

/**
 * Protecting uploaded originals and backup problems (ADR-0012 D12.7, ADR-0011 D11.2), against
 * real object storage: buckets of their own, so other tests' objects don't count.
 */
const owner = createDb(inject('testDatabaseUrl'));
const s = testS3();
// Originals can't be deleted, so each run gets buckets of its own.
const RUN = randomUUID().slice(0, 8);
const mainS = { ...s.main, bucket: `photos-test-protect-${RUN}` };
const backupS = { ...s.backups, bucket: `photos-test-protect-${RUN}-b` };
const main = createBlobStore(mainS);
const backup = createBlobStore(backupS);
const lib = randomUUID();

const openActions = async () =>
  (
    await owner.db.execute<{ topic: string; summary: string }>(
      sql`select topic, summary from server_actions where status = 'open' and topic is not null order by topic`,
    )
  ).rows;

async function putOriginal(content: string) {
  const hash = createHash('sha256').update(content).digest('hex');
  await main.putIfAbsent(keys.original(lib, hash), Buffer.from(content));
  return hash;
}

beforeAll(async () => {
  await initBuckets(mainS, backupS);
});
afterEach(async () => {
  await owner.db.execute(sql`delete from server_actions where topic is not null`);
});
afterAll(async () => {
  await owner.pool.end();
});

describe('backup problems (D11.2)', () => {
  it('raises one action per topic while it is open, and a success resolves it', async () => {
    expect(await raiseProblem(owner.db, 'database', 'Database backup failed: x')).toBe(true);
    expect(await raiseProblem(owner.db, 'database', 'Database backup failed: y')).toBe(false);
    expect(await raiseProblem(owner.db, 'originals', 'Uploaded originals: z')).toBe(true);
    expect((await openActions()).map((a) => a.topic)).toEqual(['database', 'originals']);
    expect(await resolveProblem(owner.db, 'database')).toBe(true);
    expect((await openActions()).map((a) => a.topic)).toEqual(['originals']);
    // A new problem after the resolution raises a new action.
    expect(await raiseProblem(owner.db, 'database', 'Database backup failed: again')).toBe(true);
  });

  it('raises an overdue backup', async () => {
    const old = new Date(Date.now() - 30 * 3600 * 1000);
    await owner.db.execute(sql`delete from backup_runs`);
    await owner.db.execute(
      sql`insert into backup_runs (status, trigger, started_at, finished_at, file_name)
          values ('succeeded', 'scheduled', ${old}, ${old}, 'photos-old.dump')`,
    );
    const r = await checkBackups(owner.db, 'external', main);
    expect(r.overdue).toBe(true);
    expect((await openActions()).map((a) => a.topic)).toEqual(['database']);
    await owner.db.execute(sql`delete from backup_runs`);
  });
});

describe('copy protection', () => {
  it('copies new originals once, checked by hash; a second run copies nothing', async () => {
    const a = await putOriginal(`a ${Math.random()}`);
    const b = await putOriginal(`b ${Math.random()}`);
    const first = await copyOriginals(main, backup);
    expect(first.failed).toEqual([]);
    expect(first.copied).toBeGreaterThanOrEqual(2);
    expect(await backup.head(keys.original(lib, a))).not.toBeNull();
    expect(await backup.head(keys.original(lib, b))).not.toBeNull();
    const second = await copyOriginals(main, backup);
    expect(second).toEqual({ copied: 0, bytes: 0, failed: [] });
  });

  it('reports a copy whose content does not match its key', async () => {
    const wrong = keys.original(lib, 'f'.repeat(64));
    await main.putIfAbsent(wrong, Buffer.from('not what the key says'));
    const r = await copyOriginals(main, backup);
    expect(r.failed.map((f) => f.key)).toContain(wrong);
    expect(r.failed.find((f) => f.key === wrong)!.error).toContain('SHA-256');
  });

  it('a failed copy raises one action; the next success resolves it', async () => {
    const broken = createBlobStore({ ...backupS, secretAccessKey: 'wrong-secret' });
    const p1 = await protectOriginals(owner.db, 'copy', main, broken);
    const p2 = await protectOriginals(owner.db, 'copy', main, broken);
    expect([p1.status, p2.status]).toEqual(['failed', 'failed']);
    expect(await openActions()).toHaveLength(1);
    expect((await openActions())[0]!.summary).toMatch(/^Uploaded originals:/);
    // A fresh pair of buckets, so the bad-hash object of the previous test isn't in the way.
    const tag = randomUUID().slice(0, 8);
    const cleanMain = { ...mainS, bucket: `photos-test-protect-${tag}` };
    const cleanBackup = { ...backupS, bucket: `photos-test-protect-${tag}-b` };
    await initBuckets(cleanMain, cleanBackup);
    const good = await protectOriginals(
      owner.db,
      'copy',
      createBlobStore(cleanMain),
      createBlobStore(cleanBackup),
    );
    expect(good.status).toBe('copied');
    expect(await openActions()).toHaveLength(0);
  });
});

describe('versioning protection', () => {
  it('verifies versioning, and raises an action when it is off', async () => {
    const bucket = `photos-test-versioning-${RUN}`;
    const v = createBlobStore({ ...mainS, bucket });
    await initBuckets({ ...mainS, bucket }, backupS);
    expect((await protectOriginals(owner.db, 'versioning', v, backup)).status).toBe('verified');

    await s3Client(mainS).send(
      new PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Suspended' },
      }),
    );
    const off = await checkBackups(owner.db, 'versioning', v);
    expect(off.versioning).toBe('Suspended');
    expect((await openActions()).map((a) => a.topic)).toContain('originals');

    await s3Client(mainS).send(
      new PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Enabled' },
      }),
    );
    await checkBackups(owner.db, 'versioning', v);
    expect((await openActions()).map((a) => a.topic)).not.toContain('originals');
  });
});

describe('restore check', () => {
  it('lists every uploaded original the database refers to that is not in the bucket', async () => {
    const present = await putOriginal(`present ${Math.random()}`);
    const absent = createHash('sha256').update(`absent ${Math.random()}`).digest('hex');
    // Uploads rows in the test library, pointing at objects in the test library's prefix.
    await main.putIfAbsent(keys.original(TEST_LIBRARY_ID, present), Buffer.from('x'));
    const src = (
      await owner.db.execute<{ id: string }>(
        sql`select id from sources where library_id = ${TEST_LIBRARY_ID} and kind = 'upload'`,
      )
    ).rows[0]!.id;
    await owner.db
      .execute(sql`insert into uploads (library_id, source_id, path, content_hash, size, format, kind, status)
      values (${TEST_LIBRARY_ID}, ${src}, ${`r/${present}.jpg`}, ${present}, 1, 'jpeg', 'photo', 'done'),
             (${TEST_LIBRARY_ID}, ${src}, ${`r/${absent}.jpg`}, ${absent}, 1, 'jpeg', 'photo', 'done')`);
    try {
      const missing = await missingOriginals(owner.db, s3OriginalStore(main));
      expect(missing).toContain(`${TEST_LIBRARY_ID}/r/${absent}.jpg`);
      expect(missing).not.toContain(`${TEST_LIBRARY_ID}/r/${present}.jpg`);
    } finally {
      await owner.db.execute(sql`delete from uploads where path like 'r/%'`);
    }
  });
});
