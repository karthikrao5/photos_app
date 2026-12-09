import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('mobile (D1.3)', () => {
  test('responsive grid and swipeable viewer', async ({ page }) => {
    await signIn(page);
    const timeline = page.getByTestId('timeline');
    await timeline.locator('.cell').first().click();
    const viewer = page.getByTestId('viewer');
    await expect(viewer).toHaveAttribute('data-position', '0');
    // Swipe left to go to the next photo.
    await viewer.dispatchEvent('touchstart', {
      touches: [{ identifier: 0, clientX: 300, clientY: 300 }],
    });
    await viewer.dispatchEvent('touchend', {
      changedTouches: [{ identifier: 0, clientX: 100, clientY: 300 }],
    });
    await expect(viewer).toHaveAttribute('data-position', '1');
  });
});
