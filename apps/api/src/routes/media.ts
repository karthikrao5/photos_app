import path from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { BrowseApi } from '../library/browse.ts';

/**
 * Image bytes. Generated images are addressed by content hash, so they can be cached forever.
 * Originals come from object storage or the library's folder (D2.2, D12.1); HEIC originals are served as a generated
 * full-size JPEG because browsers can't display HEIC.
 */
const PLACEHOLDER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3" fill="#8884"/></svg>',
);
const MIME = { jpeg: 'image/jpeg', png: 'image/png' } as const;
const ORIGINAL_MIME = { ...MIME, heic: 'image/heic' } as const;
const HASH = /^[0-9a-f]{64}$/;

function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
  let start: number;
  let end: number;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start > end || start >= size ? 'invalid' : { start, end };
}

async function sendFile(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: {
    size: number;
    mime: string;
    etag: string;
    cache: string;
    open: (r?: { start: number; end: number }) => Promise<Readable>;
  },
) {
  reply
    .header('ETag', opts.etag)
    .header('Cache-Control', opts.cache)
    .header('Accept-Ranges', 'bytes');
  if (!reply.hasHeader('Content-Disposition')) reply.header('Content-Disposition', 'inline');
  reply.header('X-Content-Type-Options', 'nosniff');
  if (req.headers['if-none-match'] === opts.etag) return reply.code(304).send();
  const range = parseRange(req.headers.range, opts.size);
  if (range === 'invalid')
    return reply.code(416).header('Content-Range', `bytes */${opts.size}`).send();
  reply.type(opts.mime);
  if (range) {
    reply
      .code(206)
      .header('Content-Range', `bytes ${range.start}-${range.end}/${opts.size}`)
      .header('Content-Length', range.end - range.start + 1);
    return reply.send(await opts.open(range));
  }
  reply.header('Content-Length', opts.size);
  return reply.send(await opts.open());
}

export const mediaRoutes: FastifyPluginAsync<{ browse: BrowseApi }> = async (app, { browse }) => {
  app.get<{ Params: { hash: string; kind: string } }>(
    '/media/h/:hash/:kind',
    { config: { access: 'library:viewer' }, schema: { hide: true } },
    async (req, reply) => {
      const { hash, kind } = req.params;
      if (!HASH.test(hash) || (kind !== 'thumb' && kind !== 'preview')) {
        return reply.code(404).send({ error: 'not_found', message: 'No such image.' });
      }
      const d = await browse.derivative(hash, kind);
      if (!('key' in d)) {
        // Not generated yet: a neutral placeholder the grid can show, never cached.
        if (d.status === 'unknown') {
          return reply.code(404).send({ error: 'not_found', message: 'No such image.' });
        }
        return reply
          .code(d.status === 'failed' ? 404 : 202)
          .header('Cache-Control', 'no-store')
          .type('image/svg+xml')
          .send(PLACEHOLDER);
      }
      return sendFile(req, reply, {
        size: d.size,
        mime: 'image/webp',
        etag: `"${hash}-${kind}"`,
        cache: 'private, max-age=31536000, immutable',
        open: (r) => browse.openDerived(d.key, r),
      });
    },
  );

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    '/media/items/:id/original',
    { config: { access: 'library:viewer' }, schema: { hide: true } },
    async (req, reply) => {
      const o = await browse.original(req.params.id);
      if (!o.ok) {
        const status = o.reason === 'source_unavailable' ? 503 : 404;
        const message = {
          not_found: 'No such item.',
          file_missing: 'The original file is missing.',
          source_unavailable:
            'The photos folder is unavailable, so the original can’t be shown. Previews still work.',
        }[o.reason];
        return reply.code(status).send({ error: o.reason, message });
      }
      // Download (ADR-0013, D13.1): every member gets the original as stored, with its
      // embedded metadata. Viewing a HEIC shows a JPEG rendering instead.
      if (req.query.download !== undefined) {
        reply.header('Content-Disposition', contentDisposition(path.posix.basename(o.file.path)));
        return sendFile(req, reply, {
          size: o.size,
          mime: ORIGINAL_MIME[o.format],
          etag: `"${o.hash}"`,
          cache: 'private, max-age=86400',
          open: (r) => browse.openOriginal(o.file, r),
        });
      }
      if (o.format === 'heic') {
        const full = await browse.fullJpeg(o.file);
        return sendFile(req, reply, {
          size: full.size,
          mime: 'image/jpeg',
          etag: `"${o.hash}-full"`,
          cache: 'private, max-age=86400',
          open: (r) => browse.openDerived(full.key, r),
        });
      }
      return sendFile(req, reply, {
        size: o.size,
        mime: MIME[o.format],
        etag: `"${o.hash}"`,
        cache: 'private, max-age=86400',
        open: (r) => browse.openOriginal(o.file, r),
      });
    },
  );
};

/** `attachment` with an ASCII fallback and the exact name in RFC 5987 form. */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
