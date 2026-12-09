import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('curation in the detail panel (D4.4, D3.4)', () => {
  test('edit caption, tags and date; revert; undo from a toast', async ({ page }) => {
    await signIn(page);
    await page.getByTestId('timeline').locator('.cell').first().click();
    await page.keyboard.press('i');
    const panel = page.getByTestId('detail-panel');
    await expect(panel).toBeVisible();

    // Caption saves when leaving the field.
    const caption = `Caption ${Date.now()}`;
    await panel.getByLabel('Caption').fill(caption);
    await panel.getByLabel('Title').click();
    await expect(page.getByTestId('toast').filter({ hasText: 'Set caption' })).toBeVisible();
    await expect(panel.getByTestId('history')).toContainText('Set caption');

    // Tags: Enter adds, the chip appears.
    const tag = `e2e-${Date.now() % 100000}`;
    await panel.getByLabel('Add tag').fill(tag);
    await panel.getByLabel('Add tag').press('Enter');
    await expect(panel.getByTestId('chips-tags')).toContainText(tag);

    // Approximate date, shown as entered and marked as an override; then revert.
    const date = panel.locator('[data-field="date"]');
    const before = await panel.getByTestId('effective-date').textContent();
    await date.getByRole('button', { name: 'Edit' }).click();
    await panel.getByLabel('Date precision').selectOption('year');
    await panel.getByLabel('Year').fill('1985');
    await panel.getByRole('button', { name: 'Save date' }).click();
    await expect(panel.getByTestId('effective-date')).toContainText('1985');
    await expect(date).toContainText('edited');
    await date.getByRole('button', { name: 'Revert' }).click();
    await expect(panel.getByTestId('effective-date')).toHaveText(before!);

    // Undo from the toast.
    await panel.getByLabel('Title').fill('Undo me');
    await panel.getByLabel('Title').press('Enter');
    const toast = page.getByTestId('toast').filter({ hasText: 'Set title' });
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(panel.getByLabel('Title')).toHaveValue('');

    // Clean up so reruns start from the same state.
    await panel.getByLabel('Caption').fill('');
    await panel.getByLabel('Title').click();
    await panel.getByRole('button', { name: `Remove ${tag}` }).click();
    await expect(panel.getByTestId('chips-tags')).not.toContainText(tag);
  });
});
