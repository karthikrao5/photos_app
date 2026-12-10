import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import type { DeviceGrant } from '../devices/device-passwords.ts';
import { ensureFolders } from '../library/ingest.ts';
import { acceptUpload, normalizeUploadPath, UploadRefused } from '../library/uploads.ts';
import type { BlobStore } from '../storage/blob-store.ts';

/**
 * Phone backup over WebDAV (ADR-0012, D12.3; plan M8). Upload only: a device signs in with a
 * device password (ADR-0011, D11.4), sees only its own folder of the library's uploads, may
 * list it and add new files, and can never read, delete, overwrite, move or rename anything.
 */
export const DAV_METHODS = ['PROPFIND', 'PROPPATCH', 'MKCOL', 'COPY', 'MOVE', 'LOCK', 'UNLOCK'];
const ALLOW =
  'OPTIONS, PROPFIND, HEAD, GET, PUT, MKCOL, LOCK, UNLOCK, DELETE, MOVE, COPY, PROPPATCH';

export interface DavDeps {
  db: Db;
  blob: BlobStore;
  verify: (id: string, secret: string) => Promise<DeviceGrant | null>;
  inLibrary: <T>(grant: DeviceGrant, fn: () => Promise<T>) => Promise<T>;
  enqueue: (uploadId: string) => Promise<void>;
  /** Failed sign-ins allowed per IP and minute. */
  maxFailures?: number;
}

type Target =
  | { kind: 'collection'; path: string; name: string }
  | { kind: 'file'; path: string; name: string; size: number; hash: string; createdAt: Date };

const xmlEscape = (s: string) =>
  s.replace(
    /[<>&'"]/g,
    (c) => `&${{ '<': 'lt', '>': 'gt', '&': 'amp', "'": 'apos', '"': 'quot' }[c]};`,
  );

function failureCounter(max: number) {
  const fails = new Map<string, { n: number; until: number }>();
  return {
    blocked(ip: string) {
      const f = fails.get(ip);
      return !!f && f.until > Date.now() && f.n >= max;
    },
    fail(ip: string) {
      const now = Date.now();
      const f = fails.get(ip);
      if (!f || f.until <= now) fails.set(ip, { n: 1, until: now + 60_000 });
      else f.n++;
      if (fails.size > 10_000) {
        for (const [k, v] of fails) if (v.until <= now) fails.delete(k);
      }
    },
  };
}

export async function davRoutes(app: FastifyInstance, deps: DavDeps) {
  const { db } = deps;
  const failures = failureCounter(deps.maxFailures ?? 10);

  // Bodies are never parsed here: PUT streams straight to storage, other bodies are ignored.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_req, _payload, done) => done(null));

  const challenge = (reply: FastifyReply) =>
    reply
      .code(401)
      .header('www-authenticate', 'Basic realm="Photos backup", charset="UTF-8"')
      .send({ error: 'unauthenticated', message: 'Sign in with a device password.' });

  async function authenticate(req: FastifyRequest, reply: FastifyReply) {
    if (failures.blocked(req.ip)) {
      reply.code(429).send({ error: 'rate_limited', message: 'Too many failed sign-ins.' });
      return null;
    }
    const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization ?? '');
    if (!m) {
      challenge(reply);
      return null;
    }
    const decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
    const i = decoded.indexOf(':');
    const grant =
      i > 0
        ? await deps.verify(decoded.slice(0, i).trim().toLowerCase(), decoded.slice(i + 1))
        : null;
    if (!grant) {
      failures.fail(req.ip);
      challenge(reply);
      return null;
    }
    return grant;
  }

  /** The request path below /dav, as segments; null if it can't be a path. */
  function relPath(req: FastifyRequest): string | null {
    const raw = (req.raw.url ?? '').split('?')[0]!.replace(/^\/dav\/?/, '');
    if (!raw) return '';
    let decoded: string;
    try {
      decoded = raw
        .split('/')
        .map((s) => decodeURIComponent(s))
        .join('/');
    } catch {
      return null;
    }
    return normalizeUploadPath(decoded);
  }

  const uploadSource = async () =>
    (
      await db.execute<{ id: string }>(
        sql`select id from sources where kind = 'upload'
            and library_id = current_setting('app.library_id')::uuid`,
      )
    ).rows[0]?.id ?? null;

  async function resolve(sourceId: string, full: string, root: boolean): Promise<Target | null> {
    const name = full.split('/').pop()!;
    if (root) return { kind: 'collection', path: full, name };
    const file = (
      await db.execute<{ size: number; hash: string; created_at: Date }>(
        sql`select size::float8 as size, content_hash as hash, created_at from uploads
            where source_id = ${sourceId} and path = ${full}`,
      )
    ).rows[0];
    if (file) {
      return {
        kind: 'file',
        path: full,
        name,
        size: file.size,
        hash: file.hash,
        createdAt: new Date(file.created_at),
      };
    }
    const dir = await db.execute(
      sql`select 1 from folders where source_id = ${sourceId} and path = ${full}
          union all
          select 1 from (select 1 from uploads
            where source_id = ${sourceId} and starts_with(path, ${`${full}/`}) limit 1) u`,
    );
    return dir.rows.length ? { kind: 'collection', path: full, name } : null;
  }

  async function children(sourceId: string, dir: string): Promise<Target[]> {
    const prefix = `${dir}/`;
    const fileRows = (
      await db.execute<{ path: string; size: number; hash: string; created_at: Date }>(
        sql`select path, size::float8 as size, content_hash as hash, created_at from uploads
            where source_id = ${sourceId} and starts_with(path, ${prefix})
              and strpos(substr(path, ${prefix.length + 1}), '/') = 0
            order by path`,
      )
    ).rows;
    const dirRows = (
      await db.execute<{ name: string }>(
        sql`select distinct split_part(substr(path, ${prefix.length + 1}), '/', 1) as name from (
              select path from folders where source_id = ${sourceId} and starts_with(path, ${prefix})
              union all
              select path from uploads where source_id = ${sourceId} and starts_with(path, ${prefix})
                and strpos(substr(path, ${prefix.length + 1}), '/') > 0) p
            order by 1`,
      )
    ).rows;
    return [
      ...dirRows.map((d) => ({ kind: 'collection' as const, path: prefix + d.name, name: d.name })),
      ...fileRows.map((f) => ({
        kind: 'file' as const,
        path: f.path,
        name: f.path.slice(prefix.length),
        size: f.size,
        hash: f.hash,
        createdAt: new Date(f.created_at),
      })),
    ];
  }

  /** `/dav/…` for a path in the device's folder (the folder itself is `/dav/`). */
  function href(grant: DeviceGrant, t: Target) {
    const rel = t.path === grant.folderName ? '' : t.path.slice(grant.folderName.length + 1);
    const enc = rel ? rel.split('/').map(encodeURIComponent).join('/') : '';
    return `/dav/${enc}${t.kind === 'collection' && enc ? '/' : ''}`;
  }

  function propXml(grant: DeviceGrant, t: Target) {
    const props =
      t.kind === 'collection'
        ? `<d:resourcetype><d:collection/></d:resourcetype>`
        : `<d:resourcetype/><d:getcontentlength>${t.size}</d:getcontentlength>` +
          `<d:getetag>"${t.hash}"</d:getetag>` +
          `<d:getlastmodified>${t.createdAt.toUTCString()}</d:getlastmodified>` +
          `<d:creationdate>${t.createdAt.toISOString()}</d:creationdate>`;
    return (
      `<d:response><d:href>${xmlEscape(href(grant, t))}</d:href><d:propstat><d:prop>` +
      `<d:displayname>${xmlEscape(t.name)}</d:displayname>${props}` +
      `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
    );
  }

  const forbidden = (reply: FastifyReply, message: string) =>
    reply.code(403).send({ error: 'forbidden', message });

  async function handle(req: FastifyRequest, reply: FastifyReply) {
    const method = req.method;
    if (method !== 'PUT') req.raw.resume();
    reply.header('dav', '1, 2');
    if (method === 'OPTIONS') {
      return reply.code(200).header('allow', ALLOW).header('ms-author-via', 'DAV').send();
    }
    const grant = await authenticate(req, reply);
    if (!grant) return reply;
    const rel = relPath(req);
    if (rel === null) {
      if (method === 'PUT') req.raw.resume();
      return reply.code(400).send({ error: 'bad_path', message: 'That isn’t a usable path.' });
    }
    const full = rel ? `${grant.folderName}/${rel}` : grant.folderName;

    switch (method) {
      case 'DELETE':
      case 'MOVE':
      case 'COPY':
      case 'PROPPATCH':
        return forbidden(reply, 'Backups are add-only: nothing can be deleted, moved or changed.');
      case 'LOCK': {
        // Accepted and ignored (M8): nothing here can be changed by two clients at once.
        const token = `opaquelocktoken:${randomUUID()}`;
        return reply
          .code(200)
          .header('lock-token', `<${token}>`)
          .type('application/xml; charset=utf-8')
          .send(
            `<?xml version="1.0" encoding="utf-8"?><d:prop xmlns:d="DAV:"><d:lockdiscovery><d:activelock>` +
              `<d:locktype><d:write/></d:locktype><d:lockscope><d:exclusive/></d:lockscope>` +
              `<d:depth>0</d:depth><d:timeout>Second-3600</d:timeout>` +
              `<d:locktoken><d:href>${token}</d:href></d:locktoken>` +
              `</d:activelock></d:lockdiscovery></d:prop>`,
          );
      }
      case 'UNLOCK':
        return reply.code(204).send();
    }

    return deps.inLibrary(grant, async () => {
      const sourceId = await uploadSource();
      if (!sourceId) {
        if (method === 'PUT') req.raw.resume();
        return forbidden(reply, 'This library can’t receive uploads.');
      }
      switch (method) {
        case 'PROPFIND': {
          const depth = String(req.headers.depth ?? '1').toLowerCase();
          if (depth !== '0' && depth !== '1') {
            return forbidden(reply, 'Listing with Depth: infinity isn’t supported.');
          }
          const target = await resolve(sourceId, full, !rel);
          if (!target) return reply.code(404).send({ error: 'not_found', message: 'Not found.' });
          const list = [target];
          if (depth === '1' && target.kind === 'collection') {
            list.push(...(await children(sourceId, full)));
          }
          return reply
            .code(207)
            .type('application/xml; charset=utf-8')
            .send(
              `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">${list
                .map((t) => propXml(grant, t))
                .join('')}</d:multistatus>`,
            );
        }
        case 'HEAD':
        case 'GET': {
          const target = await resolve(sourceId, full, !rel);
          if (!target) return reply.code(404).send();
          if (method === 'GET') return forbidden(reply, 'Backups are upload only.');
          if (target.kind === 'file') {
            reply
              .header('content-length', target.size)
              .header('etag', `"${target.hash}"`)
              .header('last-modified', target.createdAt.toUTCString());
          }
          return reply.code(200).send();
        }
        case 'MKCOL': {
          if (!rel) return reply.code(405).send();
          const target = await resolve(sourceId, full, false);
          if (target?.kind === 'file') return reply.code(405).send();
          await db.transaction((tx) => ensureFolders(tx, sourceId, full));
          return reply.code(201).send();
        }
        case 'PUT': {
          if (!rel) {
            req.raw.resume();
            return reply.code(405).send();
          }
          const length = Number(req.headers['content-length']);
          if (Number.isFinite(length)) {
            const room = (
              await db.execute<{ room: number | null; taken: boolean }>(
                sql`select (l.quota_bytes - l.used_bytes)::float8 as room,
                      exists (select 1 from uploads where source_id = ${sourceId} and path = ${full}) as taken
                    from libraries l where l.id = current_setting('app.library_id')::uuid`,
              )
            ).rows[0];
            if (room && room.room !== null && !room.taken && length > room.room) {
              req.raw.resume();
              return reply.code(507).header('connection', 'close').send({
                error: 'quota',
                message: 'This library has no storage left for this file.',
              });
            }
          }
          try {
            const r = await acceptUpload(
              { db, blob: deps.blob, enqueue: deps.enqueue },
              { path: full, body: req.raw },
            );
            return reply.code(r.status === 'created' ? 201 : 204).send();
          } catch (err) {
            if (!(err instanceof UploadRefused)) throw err;
            const code = {
              quota: 507,
              unsupported: 415,
              exists: 403,
              bad_path: 400,
              no_source: 403,
            }[err.reason];
            return reply.code(code).send({ error: err.reason, message: err.message });
          }
        }
        default:
          return reply.code(405).header('allow', ALLOW).send();
      }
    });
  }

  for (const url of ['/dav', '/dav/*']) {
    app.route({
      method: ['OPTIONS', 'HEAD', 'GET', 'PUT', 'DELETE', ...DAV_METHODS],
      url,
      config: { access: 'device' },
      // WebDAV for backup apps, not part of the JSON API: kept out of the API docs.
      schema: { hide: true },
      exposeHeadRoute: false,
      handler: handle,
    });
  }
}
