import { createHash, randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutBucketLifecycleConfigurationCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import type { S3Settings } from '../config.ts';

/**
 * Everything the app keeps outside the database lives in object storage (ADR-0012, D12.5):
 * uploaded originals, generated images, upload staging and database backups. Any S3-compatible
 * service works.
 *
 * Originals are written once and never overwritten or deleted (D12.2, D2.1): there is no call
 * that deletes or replaces them. Only staging, generated images and backup dumps can be
 * removed, which `remove` enforces and test/storage-guard.test.ts checks.
 */
/**
 * Streaming uploads hold at most queueSize parts (plus one being filled) in memory: 5 MiB parts
 * (the S3 minimum), two in flight, keep a 2 GB upload under 50 MB of memory (plan, chunk 17)
 * and still allow objects up to 50 GB (10,000 parts).
 */
const MULTIPART = { partSize: 5 * 2 ** 20, queueSize: 2 };

export interface BlobStore {
  readonly bucket: string;
  /** Writes unless the key exists; never replaces an existing object. */
  putIfAbsent(
    key: string,
    body: Buffer | Readable,
    opts?: { contentType?: string },
  ): Promise<'created' | 'exists'>;
  /** Streams to `staging/<uuid>` while hashing: the caller then promotes or removes it. */
  putStaged(body: Readable, opts?: { headBytes?: number }): Promise<StagedObject>;
  /** Copies a staged object to its final key unless that exists, then removes the staged one. */
  promote(stagingKey: string, finalKey: string): Promise<'created' | 'exists'>;
  get(key: string, range?: { start: number; end: number }): Promise<Readable>;
  getBuffer(key: string): Promise<Buffer>;
  head(key: string): Promise<{ size: number } | null>;
  list(prefix: string): AsyncIterable<{ key: string; size: number; lastModified: Date }>;
  /** Only staging/, derived/ and db/ objects can be removed. */
  remove(key: string): Promise<void>;
  /** Removes every object under a removable prefix. */
  removePrefix(prefix: string): Promise<number>;
  isAvailable(): Promise<boolean>;
  /** The bucket's versioning: 'Enabled', 'Suspended', or 'Off' when never turned on. */
  versioning(): Promise<'Enabled' | 'Suspended' | 'Off'>;
}

export interface StagedObject {
  key: string;
  sha256: string;
  size: number;
  /** The first bytes, for recognising the format. */
  head: Buffer;
}

const REMOVABLE = /^(staging|derived|db)\//;

export const keys = {
  original: (libraryId: string, hash: string) =>
    `originals/${libraryId}/${hash.slice(0, 2)}/${hash}`,
  derived: (libraryId: string, hash: string, kind: 'thumb' | 'preview' | 'full') =>
    `derived/${libraryId}/${hash.slice(0, 2)}/${hash}-${kind}.${kind === 'full' ? 'jpg' : 'webp'}`,
  derivedPrefix: (libraryId: string) => `derived/${libraryId}/`,
  staging: () => `staging/${randomUUID()}`,
  backup: (name: string) => `db/${name}`,
};

export function s3Client(s: S3Settings): S3Client {
  return new S3Client({
    endpoint: s.endpoint,
    region: s.region,
    forcePathStyle: s.forcePathStyle,
    credentials:
      s.accessKeyId && s.secretAccessKey
        ? { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey }
        : undefined,
    // Checksums on every request: some S3-compatible stores reject the newer defaults.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

const status = (err: unknown) =>
  err instanceof S3ServiceException ? err.$metadata.httpStatusCode : undefined;
const isPreconditionFailed = (err: unknown) =>
  status(err) === 412 || (err as { name?: string })?.name === 'PreconditionFailed';
const isNotFound = (err: unknown) =>
  status(err) === 404 || ['NotFound', 'NoSuchKey'].includes((err as { name?: string })?.name ?? '');

export function createBlobStore(settings: S3Settings, client = s3Client(settings)): BlobStore {
  const Bucket = settings.bucket;

  const store: BlobStore = {
    bucket: Bucket,

    async putIfAbsent(key, body, opts) {
      try {
        if (Buffer.isBuffer(body)) {
          await client.send(
            new PutObjectCommand({
              Bucket,
              Key: key,
              Body: body,
              ContentType: opts?.contentType,
              IfNoneMatch: '*',
            }),
          );
        } else {
          await new Upload({
            client,
            params: {
              Bucket,
              Key: key,
              Body: body,
              ContentType: opts?.contentType,
              IfNoneMatch: '*',
            },
            ...MULTIPART,
          }).done();
        }
        return 'created';
      } catch (err) {
        if (isPreconditionFailed(err)) return 'exists';
        throw err;
      }
    },

    async putStaged(body, opts) {
      const key = keys.staging();
      const headBytes = opts?.headBytes ?? 64;
      const hash = createHash('sha256');
      let size = 0;
      const head: Buffer[] = [];
      let headLen = 0;
      const tap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          size += chunk.length;
          if (headLen < headBytes) {
            head.push(chunk.subarray(0, headBytes - headLen));
            headLen += Math.min(chunk.length, headBytes - headLen);
          }
          cb(null, chunk);
        },
      });
      body.on('error', (e) => tap.destroy(e));
      const upload = new Upload({
        client,
        params: { Bucket, Key: key, Body: body.pipe(tap) },
        ...MULTIPART,
      });
      try {
        await upload.done();
      } catch (err) {
        await upload.abort().catch(() => {});
        await store.remove(key).catch(() => {});
        throw err;
      }
      return { key, sha256: hash.digest('hex'), size, head: Buffer.concat(head) };
    },

    async promote(stagingKey, finalKey) {
      if (!stagingKey.startsWith('staging/')) throw new Error(`Not a staged object: ${stagingKey}`);
      let result: 'created' | 'exists' = 'created';
      if (await store.head(finalKey)) result = 'exists';
      else {
        try {
          await client.send(
            new CopyObjectCommand({
              Bucket,
              Key: finalKey,
              CopySource: `${Bucket}/${encodeURI(stagingKey)}`,
              IfNoneMatch: '*',
            }),
          );
        } catch (err) {
          if (!isPreconditionFailed(err)) throw err;
          result = 'exists';
        }
      }
      await store.remove(stagingKey);
      return result;
    },

    async get(key, range) {
      const r = await client.send(
        new GetObjectCommand({
          Bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
        }),
      );
      return r.Body as Readable;
    },

    async getBuffer(key) {
      const r = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    },

    async head(key) {
      try {
        const r = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return { size: r.ContentLength ?? 0 };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async *list(prefix) {
      let ContinuationToken: string | undefined;
      do {
        const r = await client.send(
          new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken }),
        );
        for (const o of r.Contents ?? []) {
          yield { key: o.Key!, size: o.Size ?? 0, lastModified: o.LastModified ?? new Date(0) };
        }
        ContinuationToken = r.IsTruncated ? r.NextContinuationToken : undefined;
      } while (ContinuationToken);
    },

    async remove(key) {
      if (!REMOVABLE.test(key)) throw new Error(`Refusing to remove ${key}: originals are kept`);
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
      // A staged upload that was refused or abandoned is gone for good, every version of it,
      // so refused uploads don't take up space until the lifecycle rule runs.
      if (key.startsWith('staging/')) {
        const v = await client.send(new ListObjectVersionsCommand({ Bucket, Prefix: key }));
        for (const o of [...(v.Versions ?? []), ...(v.DeleteMarkers ?? [])]) {
          if (o.Key === key && o.VersionId) {
            await client.send(
              new DeleteObjectCommand({ Bucket, Key: key, VersionId: o.VersionId }),
            );
          }
        }
      }
    },

    async removePrefix(prefix) {
      if (!REMOVABLE.test(prefix)) throw new Error(`Refusing to remove ${prefix}`);
      let n = 0;
      for await (const o of store.list(prefix)) {
        await store.remove(o.key);
        n++;
      }
      return n;
    },

    async versioning() {
      const r = await client.send(new GetBucketVersioningCommand({ Bucket }));
      return r.Status === 'Enabled' || r.Status === 'Suspended' ? r.Status : 'Off';
    },

    async isAvailable() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
        return true;
      } catch {
        return false;
      }
    },
  };
  return store;
}

/**
 * Creates the buckets if needed (`cli storage:init`, run by the migrate step): versioning on
 * both, so an object overwritten or deleted by mistake outside the app can be recovered, and a
 * rule expiring abandoned upload staging after a day.
 */
export async function initBuckets(main: S3Settings, backup: S3Settings): Promise<string[]> {
  const done: string[] = [];
  for (const s of [main, backup]) {
    const client = s3Client(s);
    try {
      await client.send(new HeadBucketCommand({ Bucket: s.bucket }));
    } catch {
      await client.send(new CreateBucketCommand({ Bucket: s.bucket }));
      done.push(`created bucket ${s.bucket}`);
    }
    await client.send(
      new PutBucketVersioningCommand({
        Bucket: s.bucket,
        VersioningConfiguration: { Status: 'Enabled' },
      }),
    );
    // Versions of removable objects (staging, regenerated images, expired dumps) don't pile up.
    const forget = (id: string, prefix: string, days: number) => ({
      ID: id,
      Status: 'Enabled' as const,
      Filter: { Prefix: prefix },
      NoncurrentVersionExpiration: { NoncurrentDays: days },
    });
    const rules =
      s === main
        ? [
            {
              ID: 'expire-staging',
              Status: 'Enabled' as const,
              Filter: { Prefix: 'staging/' },
              Expiration: { Days: 1 },
              NoncurrentVersionExpiration: { NoncurrentDays: 1 },
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
            },
            forget('forget-old-derived', 'derived/', 1),
          ]
        : [forget('forget-removed-dumps', 'db/', 7)];
    await client.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: s.bucket,
        LifecycleConfiguration: { Rules: rules },
      }),
    );
    done.push(`bucket ${s.bucket}: versioning and lifecycle rules set`);
  }
  return done;
}

/** For streams that must be collected, such as small generated images. */
export function bufferStream(buf: Buffer): Readable {
  return Readable.from([buf]);
}
