import { expect, test } from '@playwright/test';
import { libraryApi, signIn } from './helpers';

/**
 * Sentences in the search box (ADR-0016, D16.4): with the smoke stack's stand-in model,
 * "Photos in Paris from 2024 with David" becomes three chips and finds the right photo.
 */
test.describe('sentences in the search box', () => {
  test('Photos in Paris from 2024 with David', async ({ page }) => {
    await signIn(page);
    const L = libraryApi(page);
    const home = page.url();
    const h = { origin: new URL(home).origin };
    // One photo taken in Paris in 2024, with David in it.
    const list = await (await page.request.get(`${L}/lists/timeline?limit=1`)).json();
    const id: string = list.items[0].id;
    const r = await page.request.post(`${L}/edits`, {
      headers: h,
      data: {
        selection: { ids: [id] },
        set: {
          date: { precision: 'day', date: '2024-07-14' },
          location: { lat: 48.8584, lon: 2.2945, place: null },
        },
        addPeople: ['David'],
      },
    });
    expect(r.ok()).toBe(true);

    const box = page.getByTestId('search-box').getByLabel('Search');
    await box.click();
    await box.fill('Photos in Paris from 2024 with David');
    await box.press('Enter');
    await expect(page.getByTestId('understood-as')).toBeVisible();
    const chips = page.getByTestId('search-chip');
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toContainText('person: David');
    await expect(chips.nth(1)).toContainText('place: Paris');
    await expect(chips.nth(2)).toContainText('date: 2024');
    await expect(page.locator(`.cell[data-item="${id}"]`)).toBeVisible();
    await expect(page.getByTestId('list-total')).toHaveText(/^1 photo$/);

    // Removing a chip searches again, without interpreting the sentence again.
    await page.getByRole('button', { name: 'Remove date: 2024' }).click();
    await expect(chips).toHaveCount(2);
    await expect(page).toHaveURL(
      /q=person%3ADavid\+place%3AParis|q=person%3ADavid%20place%3AParis/,
    );
  });
});
