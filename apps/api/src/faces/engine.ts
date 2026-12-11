import { existsSync } from 'node:fs';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';

/**
 * Face detection and embeddings on the installation's own CPU (ADR-0016, D16.1; plan A3):
 * YuNet (MIT) finds faces and five landmarks, SFace (Apache 2.0) turns each aligned face into
 * a 128-dimension embedding. Nothing here talks to the network. This module never imports the
 * analysis model client (plan rule 8; test/faces-import.test.ts).
 */

export const FACE_MODEL = 'yunet-2023mar+sface-2021dec';
export const FACE_FILES = {
  detector: 'face_detection_yunet_2023mar.onnx',
  recognizer: 'face_recognition_sface_2021dec.onnx',
} as const;

/** Faces narrower or shorter than this, in the analysed image, are ignored (A13). */
export const MIN_FACE_PX = 40;
/** The longest side the photo is decoded at before detection and alignment. */
const DECODE_PX = 1600;
const DETECT_PX = 640;
const SCORE_MIN = 0.8;
const NMS_IOU = 0.3;
const MAX_FACES = 50;

export interface DetectedFace {
  /** Fractions of the photo's (EXIF-rotated) width and height. */
  box: { x: number; y: number; w: number; h: number };
  score: number;
  /** Unit length, 128 numbers. */
  embedding: Float32Array;
}

export interface FaceEngine {
  readonly model: string;
  detect(image: Buffer): Promise<DetectedFace[]>;
}

export const facesModelDir = (modelsDir: string) => path.join(modelsDir, 'faces');

export function hasFaceModels(modelsDir: string): boolean {
  const dir = facesModelDir(modelsDir);
  return Object.values(FACE_FILES).every((f) => existsSync(path.join(dir, f)));
}

interface Raw {
  data: Buffer;
  width: number;
  height: number;
}

interface Candidate {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  kps: [number, number][];
}

/** Decodes YuNet's outputs (per stride: class, objectness, box and landmark maps). */
function decode(out: Record<string, ort.Tensor>): Candidate[] {
  const found: Candidate[] = [];
  for (const s of [8, 16, 32]) {
    const cols = DETECT_PX / s;
    const rows = DETECT_PX / s;
    const cls = out[`cls_${s}`]!.data as Float32Array;
    const obj = out[`obj_${s}`]!.data as Float32Array;
    const bbox = out[`bbox_${s}`]!.data as Float32Array;
    const kps = out[`kps_${s}`]!.data as Float32Array;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const clamp = (v: number) => Math.min(1, Math.max(0, v));
        const score = Math.sqrt(clamp(cls[i]!) * clamp(obj[i]!));
        if (score < SCORE_MIN) continue;
        const cx = (c + bbox[i * 4]!) * s;
        const cy = (r + bbox[i * 4 + 1]!) * s;
        const w = Math.exp(bbox[i * 4 + 2]!) * s;
        const h = Math.exp(bbox[i * 4 + 3]!) * s;
        const points: [number, number][] = [];
        for (let k = 0; k < 5; k++) {
          points.push([(kps[i * 10 + 2 * k]! + c) * s, (kps[i * 10 + 2 * k + 1]! + r) * s]);
        }
        found.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, kps: points });
      }
    }
  }
  return found;
}

function iou(a: Candidate, b: Candidate): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter);
}

function nms(cands: Candidate[]): Candidate[] {
  const kept: Candidate[] = [];
  for (const c of [...cands].sort((a, b) => b.score - a.score)) {
    if (kept.every((k) => iou(k, c) < NMS_IOU)) kept.push(c);
    if (kept.length >= MAX_FACES) break;
  }
  return kept;
}

/** The five landmarks of a 112×112 aligned face (ArcFace template, as SFace expects). */
const TEMPLATE: [number, number][] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/**
 * The similarity transform (scale, rotation, shift) that best maps points `from` onto `to`,
 * least squares: [a, b, tx, ty] for x' = a·x − b·y + tx, y' = b·x + a·y + ty.
 */
export function similarity(from: [number, number][], to: [number, number][]): number[] {
  const n = from.length;
  const mean = (p: [number, number][]) => [
    p.reduce((s, q) => s + q[0], 0) / n,
    p.reduce((s, q) => s + q[1], 0) / n,
  ];
  const [fx, fy] = mean(from);
  const [tx, ty] = mean(to);
  let dot = 0;
  let cross = 0;
  let norm = 0;
  for (let i = 0; i < n; i++) {
    const px = from[i]![0] - fx!;
    const py = from[i]![1] - fy!;
    const qx = to[i]![0] - tx!;
    const qy = to[i]![1] - ty!;
    dot += px * qx + py * qy;
    cross += px * qy - py * qx;
    norm += px * px + py * py;
  }
  const a = dot / norm;
  const b = cross / norm;
  return [a, b, tx! - (a * fx! - b * fy!), ty! - (b * fx! + a * fy!)];
}

/** Cuts the 112×112 aligned face out of the decoded photo, as RGB planes (SFace's input). */
function align(img: Raw, kps: [number, number][]): Float32Array {
  // Maps template points to photo points, so each output pixel samples the photo.
  const [a, b, tx, ty] = similarity(TEMPLATE, kps) as [number, number, number, number];
  const out = new Float32Array(3 * 112 * 112);
  const plane = 112 * 112;
  for (let v = 0; v < 112; v++) {
    for (let u = 0; u < 112; u++) {
      const x = a * u - b * v + tx;
      const y = b * u + a * v + ty;
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const dx = x - x0;
      const dy = y - y0;
      for (let ch = 0; ch < 3; ch++) {
        const at = (xx: number, yy: number) =>
          xx < 0 || yy < 0 || xx >= img.width || yy >= img.height
            ? 0
            : img.data[(yy * img.width + xx) * 3 + ch]!;
        const value =
          at(x0, y0) * (1 - dx) * (1 - dy) +
          at(x0 + 1, y0) * dx * (1 - dy) +
          at(x0, y0 + 1) * (1 - dx) * dy +
          at(x0 + 1, y0 + 1) * dx * dy;
        out[ch * plane + v * 112 + u] = value;
      }
    }
  }
  return out;
}

export async function createFaceEngine(modelsDir: string): Promise<FaceEngine> {
  const dir = facesModelDir(modelsDir);
  const options: ort.InferenceSession.SessionOptions = {
    logSeverityLevel: 3,
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
  };
  const detector = await ort.InferenceSession.create(path.join(dir, FACE_FILES.detector), options);
  const recognizer = await ort.InferenceSession.create(
    path.join(dir, FACE_FILES.recognizer),
    options,
  );

  return {
    model: FACE_MODEL,
    async detect(image) {
      const { data, info } = await sharp(image, { failOn: 'none' })
        .rotate()
        .resize(DECODE_PX, DECODE_PX, { fit: 'inside', withoutEnlargement: true })
        .removeAlpha()
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true });
      const img: Raw = { data, width: info.width, height: info.height };

      // YuNet takes a 640×640 BGR image, unnormalised: the photo fits in the top left corner.
      const scale = Math.min(DETECT_PX / img.width, DETECT_PX / img.height);
      const dw = Math.max(1, Math.round(img.width * scale));
      const dh = Math.max(1, Math.round(img.height * scale));
      const small = await sharp(data, {
        raw: { width: img.width, height: img.height, channels: 3 },
      })
        .resize(dw, dh, { fit: 'fill' })
        .raw()
        .toBuffer();
      const input = new Float32Array(3 * DETECT_PX * DETECT_PX);
      const plane = DETECT_PX * DETECT_PX;
      for (let y = 0; y < dh; y++) {
        for (let x = 0; x < dw; x++) {
          const p = (y * dw + x) * 3;
          const q = y * DETECT_PX + x;
          input[q] = small[p + 2]!;
          input[plane + q] = small[p + 1]!;
          input[2 * plane + q] = small[p]!;
        }
      }
      const out = await detector.run({
        input: new ort.Tensor('float32', input, [1, 3, DETECT_PX, DETECT_PX]),
      });
      const faces: DetectedFace[] = [];
      for (const c of nms(decode(out))) {
        const k = 1 / scale;
        const box = { x: c.x * k, y: c.y * k, w: c.w * k, h: c.h * k };
        if (box.w < MIN_FACE_PX || box.h < MIN_FACE_PX) continue;
        const aligned = align(
          img,
          c.kps.map(([x, y]) => [x * k, y * k]),
        );
        const r = await recognizer.run({
          data: new ort.Tensor('float32', aligned, [1, 3, 112, 112]),
        });
        const e = Float32Array.from(r[recognizer.outputNames[0]!]!.data as Float32Array);
        const len = Math.hypot(...e) || 1;
        for (let i = 0; i < e.length; i++) e[i] = e[i]! / len;
        const x = Math.max(0, box.x);
        const y = Math.max(0, box.y);
        faces.push({
          box: {
            x: x / img.width,
            y: y / img.height,
            w: Math.min(img.width - x, box.w) / img.width,
            h: Math.min(img.height - y, box.h) / img.height,
          },
          score: c.score,
          embedding: e,
        });
      }
      return faces;
    },
  };
}

export const cosineDistance = (a: Float32Array, b: Float32Array) => {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return 1 - dot;
};
