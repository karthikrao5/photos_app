import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('keyboard triage (D4.2)', () => {
  test('Space marks reviewed and moves on; F and X; U undoes; the Inbox count goes down', async ({
    page,
  }) => {
    await signIn(page);
    await page.getByTestId('nav-inbox').click();
    await expect(page.getByTestId('list-total')).toContainText('photos');
    await page.getByTestId('start-triage').click();
    const triage = page.getByTestId('triage');
    const count = page.getByTestId('triage-inbox-count');
    await expect(count).toHaveText(/^\d+$/);
    const before = Number(await count.textContent());
    await expect(triage.locator('.viewer-img')).toBeVisible();

    await page.keyboard.press(' ');
    await expect(triage).toHaveAttribute('data-position', '1');
    await expect(count).toHaveText(String(before - 1));

    await page.keyboard.press('f');
    await expect(triage.getByText('★ Favorite')).toBeVisible();
    await page.keyboard.press('x');
    await expect(triage.getByText('Rejected', { exact: true })).toBeVisible();
    await expect(count).toHaveText(String(before - 2));

    await page.keyboard.press('ArrowLeft');
    await expect(triage).toHaveAttribute('data-position', '0');
    await expect(triage.getByText('Reviewed', { exact: true })).toBeVisible();

    // Undo all three, newest first; the Inbox count comes back.
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('u');
      await expect(page.getByTestId('toast').filter({ hasText: 'Undone' }).first()).toBeVisible();
    }
    await expect(count).toHaveText(String(before));

    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/inbox$/);
  });
});

test.describe('selection and bulk edits (D4.3, D4.6)', () => {
  test('select a range, favorite it, undo; trash one and restore it', async ({ page }) => {
    await signIn(page);
    const grid = page.getByTestId('timeline');
    const cells = grid.locator('.cell[data-item]');
    await expect(cells.nth(2)).toBeVisible();

    await cells.nth(0).locator('.cell-check').click();
    await cells.nth(2).click({ modifiers: ['Shift'] });
    await expect(page.getByTestId('selection-count')).toHaveText('3 selected');

    const bar = page.getByTestId('bulk-bar');
    // Start from a known state (an earlier failed run may have left favorites behind).
    await bar.getByRole('button', { name: 'Unfavorite' }).click();
    await expect(cells.nth(1).locator('.cell-fav')).toHaveCount(0);
    await bar.getByRole('button', { name: '★ Favorite' }).click();
    const toast = page.getByTestId('toast').filter({ hasText: 'Updated 3 items' }).last();
    await expect(toast).toBeVisible();
    await expect(cells.nth(1).locator('.cell-fav')).toBeVisible();
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(cells.nth(1).locator('.cell-fav')).toHaveCount(0);

    // Esc clears; then trash a single photo.
    await grid.press('Escape');
    await expect(bar).toBeHidden();
    const id = await cells.nth(0).getAttribute('data-item');
    await cells.nth(0).locator('.cell-check').click();
    await bar.getByRole('button', { name: 'Move to Trash' }).click();
    await expect(grid.locator(`[data-item="${id}"]`)).toHaveCount(0);

    await page.getByTestId('nav-trash').click();
    const trashed = page.getByTestId('grid-trash').locator(`[data-item="${id}"]`);
    await expect(trashed).toBeVisible();
    await trashed.locator('.cell-check').click();
    await page.getByTestId('bulk-bar').getByRole('button', { name: 'Restore' }).click();
    await expect(trashed).toHaveCount(0);
    await page.getByTestId('nav-photos').click();
    await expect(page.getByTestId('timeline').locator(`[data-item="${id}"]`)).toBeVisible();
  });
});
