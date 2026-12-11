import { expect, test } from '@playwright/test';
import { libraryApi, signIn } from './helpers';

/**
 * Image similarity (ADR-0016, D16.4, D16.5): CLIP runs in the worker for every photo; a
 * description chip ranks results ("Best matches"), and More like this opens a ranked search
 * without the photo itself.
 */
test.describe('image similarity', () => {
  test('More like this and description chips', async ({ page }) => {
    test.setTimeout(180_000);
    await signIn(page);
    const lib = libraryApi(page);
    const home = page.url();
    // Wait until the worker has embedded the library (local, no model service needed).
    await expect
      .poll(
        async () => {
          const r = await (await page.request.get(`${lib}/similarity`)).json();
          return r.total > 0 && r.done === r.total;
        },
        { timeout: 150_000, intervals: [2000] },
      )
      .toBe(true);

    await page.goto(`${home}/search?q=${encodeURIComponent('shows:"a photo"')}`);
    await expect(page.getByRole('heading', { name: 'Best matches' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Remove shows: a photo/ })).toBeVisible();
    await expect(page.getByTestId('list-total')).toHaveText(/^[\d,]+ photo/);
    const total = Number(
      ((await page.getByTestId('list-total').textContent()) ?? '0').replace(/\D/g, ''),
    );
    expect(total).toBeGreaterThan(1);

    // More like this from the viewer: a ranked search without the photo itself.
    const cell = page.locator('.cell[data-item]').first();
    const id = (await cell.getAttribute('data-item'))!;
    await cell.click();
    await page.getByTestId('more-like-this').click();
    await expect(page).toHaveURL(new RegExp(`/search\\?q=similar%3A${id}$`));
    await expect(page.getByRole('heading', { name: 'Best matches' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Remove more like this photo/ })).toBeVisible();
    await expect(page.getByTestId('list-total')).toHaveText(
      new RegExp(`^${(total - 1).toLocaleString('en-US')} `),
    );
    await expect(page.locator(`.cell[data-item="${id}"]`)).toHaveCount(0);
  });
});
