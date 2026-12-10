import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

/** A 1×1 JPEG; bytes after its end marker make each copy new content without breaking it. */
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);
const jpeg = (tag: string) => Buffer.concat([JPEG, Buffer.from([0xff, 0xd9]), Buffer.from(tag)]);

/**
 * Uploading a folder from the browser (ADR-0014, D14.4): its structure is kept, non-photos are
 * refused and listed, hidden files are skipped, and choosing it again sends nothing.
 */
test('upload a folder, then the same folder again', async ({ page }) => {
  const run = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'photos-e2e-upload-'));
  const folder = path.join(tmp, `E2E Trip ${run}`);
  await mkdir(path.join(folder, 'Day 2'), { recursive: true });
  await writeFile(path.join(folder, 'a.jpg'), jpeg(`a ${run}`));
  await writeFile(path.join(folder, 'Day 2', 'b.jpg'), jpeg(`b ${run}`));
  await writeFile(path.join(folder, 'notes.txt'), 'not a photo');
  await writeFile(path.join(folder, '.DS_Store'), 'hidden');
  try {
    await signIn(page);
    await page.getByTestId('nav-upload').click();
    await expect(page.getByRole('heading', { name: 'Upload', level: 1 })).toBeVisible();

    await page.getByTestId('upload-folder').setInputFiles(folder);
    const progress = page.getByTestId('upload-progress');
    await expect(progress).toHaveAttribute('data-phase', 'finished', { timeout: 30_000 });
    await expect(page.getByTestId('upload-counts')).toHaveText(
      '2 uploaded · 0 already there · 1 refused · 1 hidden skipped',
    );
    await expect(page.getByTestId('upload-problems')).toContainText(`E2E Trip ${run}/notes.txt`);
    await expect(page.getByRole('link', { name: 'Go to the Inbox' })).toBeVisible();

    // Again: everything is already there, nothing is sent (resuming, D14.4).
    await page.getByTestId('upload-folder').setInputFiles(folder);
    await expect(progress).toHaveAttribute('data-phase', 'finished', { timeout: 30_000 });
    await expect(page.getByTestId('upload-counts')).toHaveText(
      '0 uploaded · 2 already there · 1 refused · 1 hidden skipped',
    );
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
