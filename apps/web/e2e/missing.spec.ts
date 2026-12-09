import { expect, type Page, test } from '@playwright/test';
import { signIn } from './helpers';

/** Without a recent backup the dialog asks first; continue past it. */
async function passBackupWarning(page: Page) {
  const warning = page.getByTestId('backup-warning');
  if (await warning.isVisible())
    await warning.getByRole('button', { name: 'Continue without a backup' }).click();
}

test.describe('missing items, forgetting, duplicates (D2.4, D2.5, D7.3)', () => {
  test('forget one, then forget the rest by typing the count', async ({ page }) => {
    await signIn(page);
    await page.goto('/missing');
    const rows = page.getByTestId('missing-row');
    await expect(page.getByRole('heading', { name: 'Missing' })).toBeVisible();
    const n = await rows.count();
    test.skip(n < 2, 'needs at least two missing items (the smoke test creates them)');

    // One item: no typing needed.
    await rows.first().getByRole('checkbox').check();
    await page.getByRole('button', { name: /Forget selected/ }).click();
    const dialog = page.getByTestId('forget-dialog');
    await expect(dialog).toContainText("can't be undone");
    await passBackupWarning(page);
    await dialog.getByRole('button', { name: 'Forget 1' }).click();
    await expect(
      page.getByTestId('toast').filter({ hasText: 'Forgot 1 missing item' }).last(),
    ).toBeVisible();
    await expect(rows).toHaveCount(n - 1);

    // All of the rest: the button stays disabled until the count is typed.
    await page.getByRole('button', { name: /Forget all/ }).click();
    await passBackupWarning(page);
    const confirm = dialog.getByRole('button', { name: `Forget ${n - 1}` });
    if (n - 1 > 1) {
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel('Number of items to forget').fill(String(n - 1));
    }
    await confirm.click();
    await expect(page.getByText('Nothing is missing')).toBeVisible();
    await expect(page.getByTestId('nav-missing')).toHaveCount(0);
  });

  test('duplicates report lists groups and offers the list as a download', async ({ page }) => {
    await signIn(page);
    await page.goto('/duplicates');
    await expect(page.getByTestId('duplicates-summary')).toBeVisible();
    const groups = page.getByTestId('dup-group');
    test.skip((await groups.count()) === 0, 'no duplicates in this library');
    await expect(groups.first()).toContainText('copies');
    const download = page.waitForEvent('download');
    await page.getByTestId('download-duplicates').click();
    expect((await download).suggestedFilename()).toMatch(/^duplicates-\d{4}-\d{2}-\d{2}\.txt$/);
  });
});
