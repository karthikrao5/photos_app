import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

/**
 * Phone backup set-up on the account page (ADR-0011, D11.4): a device password is shown once
 * with the WebDAV address, works for WebDAV only, is listed, and stops working when revoked.
 */
test('create a device password, see it once, use it, revoke it', async ({ page, request }) => {
  await signIn(page);
  await page.goto('/account');
  await page.getByLabel('Device name').fill('E2E phone');
  await page.getByRole('button', { name: 'Create device password' }).click();

  const dialog = page.getByRole('dialog', { name: 'Set up your backup app' });
  await expect(dialog).toBeVisible();
  const server = (await dialog.getByTestId('dp-server').textContent())!.trim();
  const username = (await dialog.getByTestId('dp-username').textContent())!.trim();
  const password = (await dialog.getByTestId('dp-password').textContent())!.trim();
  expect(new URL(server).pathname).toBe('/dav/');
  expect(username).toMatch(/^dp_[a-z2-7]{10}$/);
  expect(password).toHaveLength(52);
  await dialog.getByRole('button', { name: 'Done' }).click();

  // Listed without its password; the password isn't anywhere on the page any more.
  const row = page
    .getByTestId('device-passwords')
    .getByRole('row')
    .filter({ hasText: 'E2E phone' });
  await expect(row).toContainText('Uploads/E2E-phone');
  await expect(row).toContainText('not used yet');
  expect(await page.content()).not.toContain(password);

  const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const propfind = () =>
    request.fetch('/dav/', { method: 'PROPFIND', headers: { authorization: basic, depth: '0' } });
  expect((await propfind()).status()).toBe(207);
  await page.reload();
  await expect(row).toContainText('last used');

  await row.getByRole('button', { name: 'Revoke' }).click();
  await page
    .getByRole('dialog', { name: /Revoke/ })
    .getByRole('button', { name: 'Revoke' })
    .click();
  await expect(row).toHaveCount(0);
  expect((await propfind()).status()).toBe(401);
});
