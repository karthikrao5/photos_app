import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Db } from '../db/client.ts';
import { devicePasswords, libraries } from '../db/schema.ts';

/**
 * Device passwords (ADR-0011, D11.4): upload-only credentials for backup apps, each tied to one
 * library and shown once. The public id is the WebDAV username; the secret has 256 bits of
 * entropy, so a plain SHA-256 is as good as a slow hash.
 */
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');
const ID_PATTERN = /^dp_[a-z2-7]{10}$/;

/** A folder name from a label: "Kim's iPhone" → "Kims-iPhone". */
export function folderNameFor(label: string): string {
  const name = label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return name || 'Device';
}

export interface CreatedDevicePassword {
  id: string;
  password: string;
  folderName: string;
}

/** Account-scoped: the current account's device passwords (src/db/scope.ts, withAccount). */
export function createDevicePasswordService(db: Db) {
  return {
    /** Null when the account isn't an editor or admin of that library. */
    async create(input: {
      label: string;
      libraryId: string;
    }): Promise<CreatedDevicePassword | null> {
      const id = `dp_${base32(randomBytes(7)).slice(0, 10)}`;
      const password = base32(randomBytes(32));
      const r = await db.execute<{ folder: string | null }>(
        sql`select create_device_password(${id}, ${input.libraryId}::uuid, ${input.label.trim()},
              ${folderNameFor(input.label)}, ${hashSecret(password)}) as folder`,
      );
      const folder = r.rows[0]?.folder;
      return folder ? { id, password, folderName: folder } : null;
    },

    async list() {
      return db
        .select({
          id: devicePasswords.id,
          label: devicePasswords.label,
          libraryId: devicePasswords.libraryId,
          libraryName: libraries.name,
          folderName: devicePasswords.folderName,
          createdAt: devicePasswords.createdAt,
          lastUsedAt: devicePasswords.lastUsedAt,
        })
        .from(devicePasswords)
        .leftJoin(libraries, eq(libraries.id, devicePasswords.libraryId))
        .where(isNull(devicePasswords.revokedAt))
        .orderBy(desc(devicePasswords.createdAt));
    },

    /** Revokes one of the account's device passwords at once. False if there was none. */
    async revoke(id: string): Promise<boolean> {
      const r = await db
        .update(devicePasswords)
        .set({ revokedAt: new Date() })
        .where(and(eq(devicePasswords.id, id), isNull(devicePasswords.revokedAt)))
        .returning({ id: devicePasswords.id });
      return r.length > 0;
    },
  };
}
export type DevicePasswordService = ReturnType<typeof createDevicePasswordService>;

export interface DeviceGrant {
  id: string;
  accountId: string;
  libraryId: string;
  folderName: string;
}

/**
 * Checks a WebDAV sign-in (Basic credentials) before any scope exists. Null for an unknown id,
 * a wrong secret, or a password that no longer grants uploading (D11.4), on every request.
 */
export async function verifyDevicePassword(
  pool: pg.Pool,
  id: string,
  secret: string,
): Promise<DeviceGrant | null> {
  if (!ID_PATTERN.test(id) || secret.length > 200) return null;
  const r = await pool.query<{
    secret_hash: string;
    account_id: string;
    library_id: string;
    folder_name: string;
    active: boolean;
  }>('select * from resolve_device_password($1)', [id]);
  const row = r.rows[0];
  const given = Buffer.from(hashSecret(secret), 'hex');
  const stored = Buffer.from(row?.secret_hash ?? '0'.repeat(64), 'hex');
  const match = timingSafeEqual(given, stored);
  if (!row || !match || !row.active) return null;
  await pool.query('select touch_device_password($1)', [id]);
  return { id, accountId: row.account_id, libraryId: row.library_id, folderName: row.folder_name };
}
