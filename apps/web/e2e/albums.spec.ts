import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('albums and folders (D5.1, D5.2)', () => {
  test('create an album from a selection, reorder, set cover, triage, delete', async ({ page }) => {
    await signIn(page);
    const title = `E2E album ${Date.now() % 100000}`;
    const cells = page.getByTestId('timeline').locator('.cell[data-item]');
    await cells.first().waitFor();
    const ids = await Promise.all([0, 1, 2].map((i) => cells.nth(i).getAttribute('data-item')));

    // Select three photos and add them to a new album from the bulk bar.
    await cells.nth(0).locator('.cell-check').click();
    await cells.nth(2).click({ modifiers: ['Shift'] });
    const bar = page.getByTestId('bulk-bar');
    await bar.getByRole('button', { name: 'Add to album' }).click();
    await page.getByTestId('album-picker').getByLabel('Album').fill(title);
    await page.getByTestId('album-picker').getByLabel('Album').press('Enter');
    await expect(
      page
        .getByTestId('toast')
        .filter({ hasText: `Added to album “${title}”` })
        .last(),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // The album shows them in selection order, labelled as an album.
    await page.getByTestId('nav-albums').click();
    await page.getByTestId('album-card').filter({ hasText: title }).click();
    await expect(page.getByTestId('kind-label')).toContainText('Album');
    await expect(page.getByTestId('album-title')).toHaveText(title);
    const grid = page.locator('.cell[data-item]');
    await expect(grid).toHaveCount(3);
    expect(await grid.evaluateAll((els) => els.map((e) => e.getAttribute('data-item')))).toEqual(
      ids,
    );

    // Reorder by dragging the first photo past the second.
    await page.getByTestId('reorder').click();
    const rg = page.getByTestId('reorder-grid');
    const src = (await rg.locator(`[data-item="${ids[0]}"]`).boundingBox())!;
    const dst = (await rg.locator(`[data-item="${ids[1]}"]`).boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(src.x + src.width / 2 + 10, src.y + src.height / 2, { steps: 3 });
    await page.mouse.move(dst.x + dst.width * 0.75, dst.y + dst.height / 2, { steps: 12 });
    await page.waitForTimeout(200);
    await page.mouse.up();
    // dnd-kit swallows clicks for 50 ms after a drop, so the drop isn't also a click.
    await page.waitForTimeout(120);
    await expect
      .poll(() =>
        page
          .getByTestId('reorder-grid')
          .locator('li')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-item'))),
      )
      .toEqual([ids[1], ids[0], ids[2]]);
    await expect(page.getByTestId('reorder')).toHaveText('Done');
    await page.getByTestId('reorder').click();
    await expect
      .poll(() => grid.evaluateAll((els) => els.map((e) => e.getAttribute('data-item'))))
      .toEqual([ids[1], ids[0], ids[2]]);

    // Set the third as cover.
    await grid.nth(2).locator('.cell-check').click();
    await page.getByTestId('bulk-bar').getByRole('button', { name: 'Set as cover' }).click();
    await expect(page.getByTestId('toast').filter({ hasText: 'Cover set' }).last()).toBeVisible();
    await page.keyboard.press('Escape');

    // Triage on the album.
    await page.getByRole('link', { name: 'Triage' }).click();
    await expect(page.getByTestId('triage').locator('.viewer-img')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/albums\//);

    // Delete it; the photos stay in the library.
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page).toHaveURL(/\/albums$/);
    await expect(page.getByTestId('album-card').filter({ hasText: title })).toHaveCount(0);
  });

  test('folders are a read-only mirror with breadcrumbs', async ({ page }) => {
    await signIn(page);
    await page.getByTestId('nav-folders').click();
    await expect(page.getByTestId('kind-label')).toContainText('Folder');
    const folderList = page.getByTestId('folder-list');
    await expect(folderList.locator('a').first()).toBeVisible();
    // The top level lists the sources (D12.1); open the indexed folder, then a folder in it.
    await folderList.locator('a').first().click();
    await expect(page.getByTestId('folder-list').locator('a').first()).toBeVisible();
    await page.getByTestId('folder-list').locator('a').first().click();
    await expect(page.getByRole('navigation', { name: 'Folder path' })).toContainText('Folders');
    await expect(page.getByRole('button', { name: /rename|delete/i })).toHaveCount(0);
  });
});
