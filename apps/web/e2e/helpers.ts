import { expect, type Page } from '@playwright/test';

/** The session comes from global-setup; just open the app. */
export async function signIn(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
}
