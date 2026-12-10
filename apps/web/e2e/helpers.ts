import { expect, type Page } from '@playwright/test';

/** The session comes from global-setup; just open the app, which opens the first library. */
export async function signIn(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/l\/[0-9a-f-]{36}$/);
}

/** The API prefix of the library the page is showing (plan M1). */
export function libraryApi(page: Page): string {
  const id = /\/l\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  if (!id) throw new Error(`not on a library page: ${page.url()}`);
  return `/api/libraries/${id}`;
}
