import sharp from 'sharp';

/** A square face crop with some margin, 160 px, from the photo's preview (the People view). */
export async function cropFace(
  preview: Buffer,
  box: { x: number; y: number; w: number; h: number },
  size = 160,
): Promise<Buffer> {
  const img = sharp(preview).rotate();
  const { width = 1, height = 1 } = await sharp(await img.clone().toBuffer()).metadata();
  const side = Math.max(box.w * width, box.h * height) * 1.6;
  const cx = (box.x + box.w / 2) * width;
  const cy = (box.y + box.h / 2) * height;
  const s = Math.max(1, Math.min(Math.round(side), width, height));
  const left = Math.round(Math.min(Math.max(0, cx - s / 2), width - s));
  const top = Math.round(Math.min(Math.max(0, cy - s / 2), height - s));
  return img
    .extract({ left, top, width: s, height: s })
    .resize(size, size)
    .jpeg({ quality: 82 })
    .toBuffer();
}
