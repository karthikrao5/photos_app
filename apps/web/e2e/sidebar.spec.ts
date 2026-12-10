import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('sidebar navigation', () => {
  test('collapses to icons, expands again, and remembers the choice', async ({ page }) => {
    await signIn(page);
    const sidebar = page.getByTestId('sidebar');
    const toggle = page.getByTestId('sidebar-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('nav-albums')).toContainText('Albums');
    const wide = (await sidebar.boundingBox())!.width;

    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThan(wide / 2);
    // Icons only, but the links keep their names and still work.
    await expect(page.getByRole('link', { name: 'Albums' })).toBeVisible();
    await expect(page.getByTestId('nav-albums').locator('.nav-label')).toHaveCSS('width', '1px');

    await page.reload();
    await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('nav-albums').click();
    await expect(page).toHaveURL(/\/albums$/);

    await page.getByTestId('sidebar-toggle').click();
    await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-expanded', 'true');
    await page.reload();
    await expect(page.getByTestId('sidebar-toggle')).toHaveAttribute('aria-expanded', 'true');
  });

  test('on a narrow screen it is a rail, and expands over the page until a link is chosen', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    const sidebar = page.getByTestId('sidebar');
    const toggle = page.getByTestId('sidebar-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const content = (await page.locator('.app-main').boundingBox())!;

    await toggle.click();
    await expect(sidebar).toHaveAttribute('data-overlay', 'true');
    // Over the page: the content doesn't move.
    expect((await page.locator('.app-main').boundingBox())!.x).toBe(content.x);
    await page.keyboard.press('Escape');
    await expect(sidebar).not.toHaveAttribute('data-overlay');

    await toggle.click();
    await page.getByTestId('nav-folders').click();
    await expect(page).toHaveURL(/\/folders$/);
    await expect(sidebar).not.toHaveAttribute('data-overlay');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });
});
