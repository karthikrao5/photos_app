import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';

/**
 * A stand-in for the analysis model service (plan A2): an OpenAI-compatible chat-completions
 * endpoint that answers deterministically, for tests and the smoke stack. Photos are described
 * by their dominant colour:
 *
 * | colour | tags | category | text in image | place guess |
 * |---|---|---|---|---|
 * | red | red, fixture | Food | TEXT RED | none |
 * | green | green, fixture | Nature | TEXT GREEN | none |
 * | blue | blue, fixture | Travel | TEXT BLUE | Paris (city) |
 * | other | grey, fixture | Other | none | none |
 *
 * POST /__mode {"mode": ...} changes behaviour: `normal`, `invalid` (unreadable answers),
 * `error` (HTTP 500), `rate-limit-once` (one 429, then normal), `refuse-schema` (400 for
 * json_schema requests). GET /__stats counts image requests.
 */
export type FakeMode = 'normal' | 'invalid' | 'error' | 'rate-limit-once' | 'refuse-schema';

export interface FakeModel {
  url: string;
  setMode(mode: FakeMode): void;
  imageRequests(): number;
  close(): Promise<void>;
}

function colourOf(r: number, g: number, b: number): 'red' | 'green' | 'blue' | 'grey' {
  const max = Math.max(r, g, b);
  if (max - Math.min(r, g, b) < 40) return 'grey';
  return max === r ? 'red' : max === g ? 'green' : 'blue';
}

const CATEGORY = { red: 'Food', green: 'Nature', blue: 'Travel', grey: 'Other' } as const;

async function describe(dataUrl: string) {
  const image = Buffer.from(dataUrl.replace(/^data:[^,]+,/, ''), 'base64');
  const { dominant } = await sharp(image).stats();
  const colour = colourOf(dominant.r, dominant.g, dominant.b);
  return {
    tags: [colour, 'fixture'],
    categories: [CATEGORY[colour]],
    description: `A photo that is mostly ${colour}.`,
    text_in_image: colour === 'grey' ? null : `TEXT ${colour.toUpperCase()}`,
    place_guess: colour === 'blue' ? { name: 'Paris', kind: 'city' } : null,
  };
}

interface ChatBody {
  messages?: { content: string | { type: string; image_url?: { url: string } }[] }[];
  response_format?: { type?: string };
}

export function startFakeModel(port = 0): Promise<FakeModel> {
  let mode: FakeMode = 'normal';
  let images = 0;
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.url === '/__mode' && req.method === 'POST') {
        mode = JSON.parse(Buffer.concat(chunks).toString()).mode;
        return send(200, { mode });
      }
      if (req.url === '/__stats') return send(200, { imageRequests: images });
      if (req.url?.endsWith('/models')) return send(200, { data: [{ id: 'fake-vision' }] });
      if (!req.url?.endsWith('/chat/completions') || req.method !== 'POST') {
        return send(404, { error: 'not found' });
      }
      const body = JSON.parse(Buffer.concat(chunks).toString()) as ChatBody;
      const image = body.messages
        ?.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .find((p) => p.type === 'image_url')?.image_url?.url;
      if (image) images++;
      if (mode === 'error') return send(500, { error: 'model crashed' });
      if (mode === 'rate-limit-once') {
        mode = 'normal';
        return send(429, { error: 'slow down' }, { 'retry-after': '1' });
      }
      if (mode === 'refuse-schema' && body.response_format?.type === 'json_schema') {
        return send(400, { error: 'response_format json_schema is not supported' });
      }
      const content =
        mode === 'invalid'
          ? 'Sorry, I can only describe photos in prose.'
          : JSON.stringify(image ? await describe(image) : {});
      return send(200, { choices: [{ message: { role: 'assistant', content } }] });
    } catch (err) {
      return send(500, { error: (err as Error).message });
    }
  });
  return new Promise((resolve) => {
    server.listen(port, () => {
      const { port: p } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${p}/v1`,
        setMode: (m) => {
          mode = m;
        },
        imageRequests: () => images,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

// Run directly (the smoke stack): `node dist/dev/fake-model.js`, port from FAKE_MODEL_PORT.
if (import.meta.url === `file://${process.argv[1]}`) {
  const m = await startFakeModel(Number(process.env.FAKE_MODEL_PORT ?? 8090));
  console.log(`fake model service at ${m.url}`);
}
