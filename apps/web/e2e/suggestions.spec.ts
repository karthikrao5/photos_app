import { expect, test } from '@playwright/test';
import { libraryApi, signIn } from './helpers';

/**
 * Suggestions from photo analysis (ADR-0015, D15.3; ADR-0016, D16.4), with the smoke stack's
 * stand-in model service: accept (undoable), hide, and search by text in the image and by
 * category.
 */
test.describe('analysis suggestions', () => {
  test('accept, undo, hide; search by text in the photo and by category', async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page);
    const lib = libraryApi(page);
    const first = await (await page.request.get(`${lib}/analysis`)).json();
    test.skip(!first.service, 'no model service configured');
    await expect
      .poll(
        async () => {
          const s = await (await page.request.get(`${lib}/analysis`)).json();
          return s.total > 0 && s.done === s.total;
        },
        { timeout: 150_000, intervals: [2000] },
      )
      .toBe(true);

    // Every analyzed photo has the stand-in's "fixture" suggestion: plain words find them.
    await page.goto(`${page.url()}/search?q=fixture`);
    await expect(page.getByTestId('list-total')).not.toHaveText(/^0 /);
    const cell = page.locator('.cell[data-item]').first();
    const id = await cell.getAttribute('data-item');
    await cell.click();
    await page.keyboard.press('i');
    const panel = page.getByTestId('detail-panel');
    const sug = panel.getByTestId('suggestions');
    await expect(sug).toContainText('from photo analysis');
    await expect(sug.getByRole('listitem').filter({ hasText: 'fixture' })).toBeVisible();

    // Accept "fixture": an ordinary tag edit, undone from the toast; the suggestion stays.
    await sug.getByRole('button', { name: 'Accept tag fixture' }).click();
    await expect(panel.getByTestId('chips-tags')).toContainText('fixture');
    await expect(sug.getByRole('listitem').filter({ hasText: 'fixture' })).toContainText('tagged');
    const toast = page.getByTestId('toast').filter({ hasText: 'Added tag' }).last();
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(panel.getByTestId('chips-tags')).not.toContainText('fixture');
    await expect(sug.getByRole('button', { name: 'Accept tag fixture' })).toBeVisible();

    // Hide it, then show it again.
    await sug.getByRole('button', { name: 'Hide suggestion fixture' }).click();
    await expect(sug.getByRole('listitem').filter({ hasText: 'fixture' })).toHaveCount(0);
    await sug.getByRole('button', { name: 'Show 1 hidden' }).click();
    await sug.getByRole('button', { name: 'Show suggestion fixture' }).click();
    await expect(sug.getByRole('listitem').filter({ hasText: 'fixture' })).toBeVisible();

    // Text in the photo and the category are searchable.
    const text = (await sug.getByTestId('suggested-text').textContent())!
      .replace('Text in the photo:', '')
      .trim();
    const category = (await sug.getByTestId('suggested-categories').textContent())!
      .replace('Categories:', '')
      .split(',')[0]!
      .trim();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    const box = page.getByTestId('search-box').getByLabel('Search');
    await box.fill(`"${text.toLowerCase()}"`);
    await box.press('Enter');
    await expect(page.locator(`.cell[data-item="${id}"]`)).toBeVisible();

    await box.fill(`category:${category.slice(0, 3)}`);
    await expect(page.getByTestId('search-suggest')).toContainText(category);
    await box.press('Enter');
    await expect(page.getByTestId('search-chip')).toHaveText(new RegExp(`category: ${category}`));
    await expect(page.locator(`.cell[data-item="${id}"]`)).toBeVisible();
  });
});
