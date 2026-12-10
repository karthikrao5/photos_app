import { type Browser, expect, type Page, test } from '@playwright/test';
import { signIn, libraryApi } from './helpers';

/** A browser context without the owner's session: what an invited person sees. */
async function viewer(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return ctx.newPage();
}

test.describe('share invites (ADR-0009 D9.3–D9.5)', () => {
  test('owner invites; viewer opens by link and by code; deleting the invite shuts them out', async ({
    page,
    browser,
  }) => {
    await signIn(page);
    await page.goto('/settings/sharing');
    await expect(page.getByRole('heading', { name: 'Sharing' })).toBeVisible();
    test.skip(
      await page.getByTestId('sharing-off').isVisible(),
      'sharing is off (SHARING_ENABLED)',
    );

    // An album with two photos, one captioned.
    const origin = new URL(page.url()).origin;
    const L = libraryApi(page);
    const h = { origin };
    const title = `Shared ${Date.now() % 100000}`;
    const label = `E2E viewer ${Date.now() % 100000}`;
    const album = await (
      await page.request.post(`${L}/albums`, { data: { title }, headers: h })
    ).json();
    const list = await (await page.request.get(`${L}/lists/timeline?limit=2`)).json();
    const ids: string[] = list.items.map((i: { id: string }) => i.id);
    await page.request.post(`${L}/edits`, {
      data: { selection: { ids }, addToAlbum: album.id },
      headers: h,
    });
    const caption = `Caption ${Date.now() % 100000}`;
    await page.request.patch(`${L}/items/${ids[0]}`, { data: { set: { caption } }, headers: h });

    // Create the invite in Settings → Sharing; the code is shown once.
    await page.reload();
    await page.getByLabel('Invite label').fill(label);
    await page.getByRole('checkbox', { name: title }).check();
    await page.getByRole('button', { name: 'Create invite' }).click();
    const code = (await page
      .getByTestId('created-code')
      .locator('.invite-code')
      .textContent())!.trim();
    expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    // By link: lands on the shared albums, opens the album and the lightbox.
    const v1 = await viewer(browser);
    await v1.goto(`/s/i/${code}`);
    await expect(v1).toHaveURL(/\/s$/);
    await v1.getByTestId('share-album').filter({ hasText: title }).click();
    await expect(v1.getByTestId('share-album-title')).toHaveText(title);
    await expect(v1.locator('.share-thumb')).toHaveCount(2);
    await v1.locator('.share-thumb').first().click();
    await expect(v1.getByTestId('share-lightbox')).toContainText(caption);
    await v1.keyboard.press('Escape');
    // No owner navigation, and owner pages stay closed.
    await expect(v1.locator('.topbar')).toHaveCount(0);
    expect((await v1.request.get(`${L}/counts`)).status()).toBe(401);

    // By typing the code (lower case, no dashes).
    const v2 = await viewer(browser);
    await v2.goto('/s');
    await v2.getByLabel('Invite code').fill(code.toLowerCase().replace(/-/g, ''));
    await v2.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(v2.getByTestId('share-album').filter({ hasText: title })).toBeVisible();

    // The owner deletes the invite: the viewer is shut out on the next request.
    page.once('dialog', (d) => void d.accept());
    await page
      .getByTestId('invite')
      .filter({ hasText: label })
      .getByRole('button', { name: 'Delete' })
      .click();
    await expect(page.getByTestId('invite').filter({ hasText: label })).toHaveCount(0);
    await v1.reload();
    await expect(v1).toHaveURL(/\/s(\?ended=1)?$/);
    await expect(v1.locator('.form-error')).toContainText('ended');
    await expect(v1.getByLabel('Invite code')).toBeVisible();

    await page.request.delete(`${L}/albums/${album.id}`, { headers: h });
  });
});
