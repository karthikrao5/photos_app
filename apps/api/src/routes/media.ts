import { stat } from 'node:fs/promises';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { BrowseApi } from '../library/browse.ts';

/**
 * Image bytes. Generated images are addressed by content hash, so they can be cached forever.
 * Originals are read from the photos folder (D2.2); HEIC originals are served as a generated
 * full-size JPEG because browsers can't display HEIC.
 */
const PLACEHOLDER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3" fill="#8884"/></svg>',
);
const MIME = { jpeg: 'image/jpeg', png: 'image/png' } as const;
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
    open: (r?: { start: number; end: number }) => NodeJS.ReadableStream;
  },
) {
  reply
    .header('ETag', opts.etag)
    .header('Cache-Control', opts.cache)
    .header('Accept-Ranges', 'bytes');
  reply.header('Content-Disposition', 'inline').header('X-Content-Type-Options', 'nosniff');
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
    return reply.send(opts.open(range));
  }
  reply.header('Content-Length', opts.size);
  return reply.send(opts.open());
}

export const mediaRoutes: FastifyPluginAsync<{ browse: BrowseApi }> = async (app, { browse }) => {
  app.get<{ Params: { hash: string; kind: string } }>(
    '/media/h/:hash/:kind',
    { schema: { hide: true } },
    async (req, reply) => {
      const { hash, kind } = req.params;
      if (!HASH.test(hash) || (kind !== 'thumb' && kind !== 'preview')) {
        return reply.code(404).send({ error: 'not_found', message: 'No such image.' });
      }
      const d = await browse.derivative(hash, kind);
      if (!('path' in d)) {
        // Not generated yet: a neutral placeholder the grid can show, never cached.
        return reply
          .code(d.status === 'failed' ? 404 : 202)
          .header('Cache-Control', 'no-store')
          .type('image/svg+xml')
          .send(PLACEHOLDER);
      }
      const st = await stat(d.path);
      return sendFile(req, reply, {
        size: st.size,
        mime: 'image/webp',
        etag: `"${hash}-${kind}"`,
        cache: 'private, max-age=31536000, immutable',
        open: (r) => browse.openDerived(d.path, r),
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    '/media/items/:id/original',
    { schema: { hide: true } },
    async (req, reply) => {
      const o = await browse.original(req.params.id);
      if (!o.ok) {
        const status = o.reason === 'source_unavailable' ? 503 : 404;
        const message = {
          not_found: 'No such item.',
          file_missing: 'The original file is missing from the photos folder.',
          source_unavailable:
            'The photos folder is unavailable, so the original can’t be shown. Previews still work.',
        }[o.reason];
        return reply.code(status).send({ error: o.reason, message });
      }
      if (o.format === 'heic') {
        const full = await browse.fullJpeg(o.hash, { path: o.rel, format: o.format });
        const st = await stat(full);
        return sendFile(req, reply, {
          size: st.size,
          mime: 'image/jpeg',
          etag: `"${o.hash}-full"`,
          cache: 'private, max-age=86400',
          open: (r) => browse.openDerived(full, r),
        });
      }
      return sendFile(req, reply, {
        size: o.size,
        mime: MIME[o.format],
        etag: `"${o.hash}"`,
        cache: 'private, max-age=86400',
        open: (r) => browse.openOriginal(o.rel, r),
      });
    },
  );
};
