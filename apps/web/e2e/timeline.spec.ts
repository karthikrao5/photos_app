import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('timeline and viewer (D5.3)', () => {
  test('browse, scroll, scrub and view', async ({ page }) => {
    await signIn(page);
    const timeline = page.getByTestId('timeline');
    await expect(page.getByText(/\d+ photos/)).toBeVisible();
    const firstHeader = timeline.locator('.day-header').first();
    await expect(firstHeader).toBeVisible();
    const topText = await firstHeader.textContent();

    // Scrolling loads later days.
    await timeline.evaluate((el) => el.scrollBy(0, 3000));
    await expect(timeline.locator('.day-header').first()).not.toHaveText(topText!);
    await expect(timeline.locator('.cell img').first()).toBeVisible();

    // The scrubber jumps to the end: the Undated section.
    const scrubber = page.getByTestId('scrubber');
    const box = (await scrubber.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 2);
    await expect(timeline.locator('.day-header', { hasText: 'Undated' })).toBeVisible();

    // Back to the top, open the first photo, step with the arrow keys.
    await page.mouse.click(box.x + box.width / 2, box.y + 1);
    await timeline.locator('.cell').first().click();
    const viewer = page.getByTestId('viewer');
    await expect(viewer).toHaveAttribute('data-position', '0');
    await expect(viewer.locator('.viewer-img')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(viewer).toHaveAttribute('data-position', '1');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect(viewer).toHaveAttribute('data-position', '1');

    await page.keyboard.press('i');
    await expect(viewer.getByLabel('Photo info')).toContainText('Files');
    await viewer.getByRole('button', { name: 'View original' }).click();
    await expect(viewer.locator('.viewer-img')).toHaveAttribute('src', /\/original$/);

    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
  });
});
