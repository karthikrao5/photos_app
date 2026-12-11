import path from 'node:path';
import {
  AutoProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  RawImage,
  env,
} from '@huggingface/transformers';

/**
 * CLIP ViT-B/32 (MIT), run on the CPU (plan A3): what a photo looks like and what a
 * description means, as comparable 512-number vectors (ADR-0016, D16.4, D16.5). Everything
 * runs on the server; the model files are bundled in the image (models/clip).
 */
export const CLIP_MODEL = 'clip-vit-base-patch32-q8';
export const CLIP_DIMENSIONS = 512;

export function modelsDir(configured: string | undefined): string {
  return configured ?? path.resolve(process.cwd(), 'models');
}

function normalize(v: Float32Array): number[] {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
}

export interface ImageEmbedder {
  embedImage(image: Buffer): Promise<number[]>;
}
export interface TextEmbedder {
  embedText(text: string): Promise<number[]>;
}

function configure(dir: string) {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = dir;
}

/** The image encoder, for the worker. Loads on first use. */
export function createImageEmbedder(dir: string): ImageEmbedder {
  let loading: Promise<{
    proc: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
    model: Awaited<ReturnType<typeof CLIPVisionModelWithProjection.from_pretrained>>;
  }> | null = null;
  const load = () => {
    configure(dir);
    loading ??= (async () => ({
      proc: await AutoProcessor.from_pretrained('clip'),
      model: await CLIPVisionModelWithProjection.from_pretrained('clip', { dtype: 'q8' }),
    }))().catch((err) => {
      loading = null;
      throw err;
    });
    return loading;
  };
  return {
    async embedImage(image) {
      const { proc, model } = await load();
      const raw = await RawImage.fromBlob(new Blob([new Uint8Array(image)]));
      const { image_embeds } = await model(await proc(raw));
      return normalize(image_embeds.data as Float32Array);
    },
  };
}

/** The text encoder, for the API's search. Loads on first use; recent texts are cached. */
export function createTextEmbedder(dir: string, cacheSize = 200): TextEmbedder {
  let loading: Promise<{
    tok: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
    model: Awaited<ReturnType<typeof CLIPTextModelWithProjection.from_pretrained>>;
  }> | null = null;
  const cache = new Map<string, Promise<number[]>>();
  const load = () => {
    configure(dir);
    loading ??= (async () => ({
      tok: await AutoTokenizer.from_pretrained('clip'),
      model: await CLIPTextModelWithProjection.from_pretrained('clip', { dtype: 'q8' }),
    }))().catch((err) => {
      loading = null;
      throw err;
    });
    return loading;
  };
  return {
    embedText(text) {
      const key = text.trim().toLowerCase();
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }
      const p = (async () => {
        const { tok, model } = await load();
        const { text_embeds } = await model(tok([key], { padding: true, truncation: true }));
        return normalize(text_embeds.data as Float32Array);
      })();
      p.catch(() => cache.delete(key));
      cache.set(key, p);
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
      return p;
    },
  };
}

/** The pgvector literal for a vector. */
export const vectorLiteral = (v: number[]) => `[${v.join(',')}]`;
