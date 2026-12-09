import { expect, type Page } from '@playwright/test';

const password = process.env.E2E_PASSWORD ?? 'correct horse battery';

export async function signIn(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/$/);
}
