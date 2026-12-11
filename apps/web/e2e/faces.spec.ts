import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

/**
 * Face recognition (ADR-0016, D16.1, D16.2) end to end on the smoke stack's worker, with the
 * real models: switch it on, upload two portraits of one person, name their group in the
 * People view, find the photos by name, confirm one, switch it off.
 */
const PORTRAITS = path.resolve(import.meta.dirname, '../../api/models/face-portraits');

test('name a face group once, find every photo of the person', async ({ page }) => {
  test.setTimeout(240_000);
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'photos-e2e-faces-'));
  const folder = path.join(tmp, 'E2E Faces');
  await mkdir(folder);
  for (const p of ['harris-ag', 'harris-vp']) {
    await copyFile(path.join(PORTRAITS, `${p}.jpg`), path.join(folder, `${p}.jpg`));
  }
  try {
    await signIn(page);
    await page.getByTestId('nav-settings').click();
    const enabled = page.getByTestId('faces-enabled');
    // The box follows the server's answer, so click and wait for it.
    await enabled.click();
    await expect(enabled).toBeChecked();
    await expect(page.getByTestId('faces-progress')).toBeVisible();

    await page.getByTestId('nav-upload').click();
    await page.getByTestId('upload-folder').setInputFiles(folder);
    await expect(page.getByTestId('upload-progress')).toHaveAttribute('data-phase', 'finished', {
      timeout: 60_000,
    });

    // The worker makes previews, finds both faces and puts them in one group.
    await page.goto((await page.getByTestId('nav-people').getAttribute('href'))!);
    await expect(page).toHaveURL(/\/people$/);
    const group = page.getByTestId('face-group').filter({ hasText: '2 faces' });
    await expect(async () => {
      await page.reload();
      await expect(group).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 150_000 });
    await group.getByLabel('Name').fill('Kamala');
    await group.getByRole('button', { name: 'Save' }).click();
    const person = page.getByTestId('people-named').getByRole('link', { name: /Kamala/ });
    await expect(person).toContainText('2 photos');

    await person.click();
    await expect(page.getByTestId('search-chip')).toContainText('person: Kamala');
    await expect(page.getByTestId('list-total')).toHaveText(/^2 photos$/);

    // Recognized, not curated: confirming adds Kamala to the photo's People.
    await page.locator('.cell').first().click();
    await page.keyboard.press('i');
    const recognized = page.getByTestId('recognized-people');
    await expect(recognized).toContainText('Kamala');
    await recognized.getByRole('button', { name: 'Confirm' }).click();
    await expect(recognized).toBeHidden();
    await page.keyboard.press('Escape');

    // Switching off deletes face data; the confirmed photo keeps Kamala as a curated person.
    await page.getByTestId('nav-settings').click();
    page.once('dialog', (d) => d.accept());
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await expect(page.getByTestId('faces-off')).toBeVisible();
    await page.getByTestId('nav-people').click();
    await expect(
      page.getByTestId('people-named').getByRole('link', { name: /Kamala/ }),
    ).toContainText('1 photo');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
