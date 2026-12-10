import { expect, test } from '@playwright/test';
import { createVerifiedUser, deleteUsers, type TestUser, universalLogin } from './auth0';
import { signIn } from './helpers';

/**
 * Members through the real Auth0 tenant (ADR-0013): Alice (the admin, the shared session)
 * invites Bob as a viewer; Bob opens the link signed out, signs in and lands in the library
 * without curation controls, and can download an original; promoted to editor he can curate;
 * he leaves from /account and loses access.
 */
test.setTimeout(150_000);

let bob: TestUser;
test.beforeAll(async () => {
  bob = await createVerifiedUser('bob');
});
test.afterAll(async () => {
  if (bob) await deleteUsers(bob.email);
});

test('invite, join by link, promote, leave', async ({ page: alice, browser }) => {
  await signIn(alice);
  const libraryId = /\/l\/([0-9a-f-]{36})/.exec(alice.url())![1]!;
  await alice.goto(`/l/${libraryId}/settings/members`);
  await alice.getByRole('button', { name: 'Create invite' }).click();
  const link = (await alice.getByTestId('invite-link').textContent())!.trim();
  expect(link).toMatch(/\/join\/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  try {
    await page.goto(new URL(link).pathname);
    await universalLogin(page, bob, { existing: true });
    await expect(page).toHaveURL(new RegExp(`/l/${libraryId}$`), { timeout: 30_000 });

    // A viewer: browsing and downloads, no curation (D13.1).
    await expect(page.getByTestId('nav-photos')).toBeVisible();
    await expect(page.getByTestId('nav-inbox')).toHaveCount(0);
    await expect(page.getByTestId('nav-trash')).toHaveCount(0);
    await page.getByTestId('timeline').locator('.cell').first().click();
    const download = page.waitForEvent('download');
    await page.getByTestId('download-original').click();
    expect((await download).suggestedFilename()).toMatch(/\.(jpe?g|png|heic)$/i);
    await page.keyboard.press('Escape');

    // Alice makes Bob an editor; his next page load can curate.
    await alice.reload();
    await alice.getByLabel(`Role of ${bob.email}`).selectOption('editor');
    await expect(alice.getByText(`${bob.email} is now an editor`)).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('nav-inbox')).toBeVisible();

    // Bob leaves from his account page.
    await page.goto('/account');
    await page.getByRole('button', { name: 'Leave', exact: true }).click();
    await page.getByRole('button', { name: 'Leave library' }).click();
    await expect(page.getByTestId('account-libraries')).toHaveCount(0);
    const gone = await page.request.get(`/api/libraries/${libraryId}/counts`);
    expect(gone.status()).toBe(404);
  } finally {
    await context.close();
  }
});
