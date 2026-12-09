import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('search (D5.4)', () => {
  test('type a filter, it becomes a chip; autocomplete; results grid; remove chip', async ({
    page,
  }) => {
    await signIn(page);
    // Give one photo a unique tag to search for.
    const tag = `srch${Date.now() % 100000}`;
    const cells = page.getByTestId('timeline').locator('.cell[data-item]');
    await cells.first().waitFor();
    const id = await cells.first().getAttribute('data-item');
    await cells.first().locator('.cell-check').click();
    const bar = page.getByTestId('bulk-bar');
    await bar.getByRole('button', { name: 'Tag' }).click();
    await bar.locator('input[aria-label="Tag"]').fill(tag);
    await bar.locator('input[aria-label="Tag"]').press('Enter');
    await expect(page.getByTestId('toast').filter({ hasText: tag }).last()).toBeVisible();
    await page.keyboard.press('Escape');

    // Autocomplete after tag:, Enter picks it and it becomes a chip.
    const box = page.getByTestId('search-box').getByLabel('Search');
    await box.click();
    await box.fill(`tag:${tag.slice(0, 6)}`);
    await expect(page.getByTestId('search-suggest')).toContainText(tag);
    await box.press('Enter');
    await expect(page.getByTestId('search-chip')).toHaveText(new RegExp(`tag: ${tag}`));
    await expect(page).toHaveURL(new RegExp(`/search\\?q=tag%3A${tag}`));
    await expect(page.getByTestId('list-total')).toHaveText('1 photo');
    await expect(page.locator('.cell[data-item]')).toHaveCount(1);
    expect(await page.locator('.cell[data-item]').first().getAttribute('data-item')).toBe(id);

    // Results are a normal grid: select all and bulk-edit (remove the tag again).
    await page.locator('.cell[data-item]').first().locator('.cell-check').click();
    await expect(page.getByTestId('bulk-bar')).toBeVisible();
    await page.getByRole('link', { name: 'Triage these' }).waitFor();

    // Plain text plus an excluding filter; removing the chip widens the search.
    await page.keyboard.press('Escape');
    await box.click();
    await box.press('End');
    await box.pressSequentially(' -fav ');
    await expect(page.getByTestId('search-chip')).toHaveCount(2);
    await page.getByRole('button', { name: `Remove tag: ${tag}` }).click();
    await expect(page.getByTestId('search-chip')).toHaveCount(1);
    await expect(page).toHaveURL(/q=-fav/);
    await expect(page.getByTestId('list-total')).not.toHaveText('1 photo');

    // Backspace in the empty box removes the last chip.
    await box.press('Backspace');
    await expect(page.getByTestId('search-chip')).toHaveCount(0);
  });
});
