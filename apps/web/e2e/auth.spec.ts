import { execSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { acceptConsent, deleteUsers, testUser, universalLogin, verifyEmail } from './auth0';

/**
 * Sign-up to a working library through the real Auth0 tenant (ADR-0011 D11.1, ADR-0010 D10.3):
 * an unverified email is refused, then a verified one creates the account; a library request
 * waits for the server command that approves it; sign out and back in.
 * Needs E2E_CLI, the command that runs the stack's server commands (scripts/smoke.sh sets it).
 */
test.use({ storageState: { cookies: [], origins: [] } });
test.skip(!process.env.E2E_CLI, 'E2E_CLI is not set');
test.setTimeout(150_000);

const user = testUser('signup');
test.afterAll(async () => {
  await deleteUsers(user.email);
});

test('sign up, verify, ask for a library, get approved, sign out and in again', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin\?next=%2F$/);

  await page.getByTestId('signup').click();
  await universalLogin(page, user);
  await expect(page.getByTestId('signin-error')).toContainText('Confirm your email address');

  await verifyEmail(user.email);
  await page.getByTestId('signin').click();
  await acceptConsent(page);
  await expect(page).toHaveURL(/\/welcome$/);

  await page.getByLabel('Name').fill('Signup library');
  await page.getByRole('button', { name: 'Ask for this library' }).click();
  await expect(page.getByTestId('library-pending')).toContainText('waiting for approval');

  const me = await (await page.request.get('/api/me')).json();
  const id: string = me.pending[0].id;
  execSync(`${process.env.E2E_CLI} libraries:approve ${id}`, { stdio: 'pipe' });

  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/l/${id}$`));
  await expect(page.getByTestId('empty-library')).toBeVisible();
  // An admin can scan (ADR-0013, D13.1).
  await expect(page.getByRole('button', { name: /scan/i })).toBeVisible();

  await page.getByTestId('account-menu').locator('summary').click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/signin/, { timeout: 30_000 });
  expect((await page.request.get('/api/me')).status()).toBe(401);

  await page.getByTestId('signin').click();
  await universalLogin(page, user);
  await expect(page).toHaveURL(new RegExp(`/l/${id}$`));
});
