import { expect, test } from '@playwright/test';
import { signIn } from '../helpers';

/**
 * Browser checks at 100k items (plan chunk 12, D1.2). Run by `SMOKE_PERF=1 scripts/smoke.sh`
 * against the production containers after `seed:perf`; skipped otherwise (E2E_PERF unset).
 */
test.skip(!process.env.E2E_PERF, 'set E2E_PERF=1 (SMOKE_PERF=1 scripts/smoke.sh) to run');
test.describe.configure({ timeout: 180_000 });

/**
 * Long tasks (> 50 ms) the browser reports from now on, plus the longest gap between animation
 * frames as a second, independent measure of the page freezing.
 */
async function watchLongTasks(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[]; __gap: number };
    w.__long = [];
    w.__gap = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(Math.round(e.duration));
    }).observe({ type: 'longtask', buffered: false });
    let last = performance.now();
    const frame = (t: number) => {
      w.__gap = Math.max(w.__gap, t - last);
      last = t;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return () =>
    page.evaluate(() => {
      const w = window as unknown as { __long: number[]; __gap: number };
      // Reported as one more "task" so the callers' max() covers both measures.
      return [...w.__long, Math.round(w.__gap)];
    });
}

test('timeline: scrolling top to bottom at 100k has no long task over 200 ms', async ({ page }) => {
  await signIn(page);
  const timeline = page.getByTestId('timeline');
  await timeline.locator('.cell img').first().waitFor();
  const height = await timeline.evaluate((el) => el.scrollHeight);
  expect(height).toBeGreaterThan(100_000); // really 100k items laid out
  const longTasks = await watchLongTasks(page);
  // Steady scrolling: a wheel-sized step every frame-ish, sampled across the whole timeline,
  // with a pause now and then for chunks to load.
  const steps = 400;
  for (let i = 1; i <= steps; i++) {
    await timeline.evaluate(
      (el, f) => el.scrollTo(0, f * (el.scrollHeight - el.clientHeight)),
      i / steps,
    );
    await page.waitForTimeout(i % 40 === 0 ? 400 : 30);
  }
  // At the very end: the last photos are drawn (the Undated header is thousands of photos up,
  // outside the virtualized window).
  const atEnd = await timeline.evaluate(
    (el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2,
  );
  expect(atEnd).toBe(true);
  await expect(timeline.locator('.cell img').last()).toBeVisible();
  const tasks = await longTasks();
  console.log(
    `during scroll: ${tasks.length - 1} long tasks; longest frame gap or task ${Math.max(0, ...tasks)} ms`,
  );
  expect(Math.max(0, ...tasks)).toBeLessThan(200);
});

test('triage: the next image shows in under 100 ms once prefetched', async ({ page }) => {
  await signIn(page);
  await page.getByTestId('nav-inbox').click();
  await page.getByTestId('start-triage').click();
  const triage = page.getByTestId('triage');
  await expect(triage.locator('.viewer-img')).toBeVisible();
  const times: number[] = [];
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(600); // the prefetch of the next previews
    const ms = await page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const before = document.querySelector<HTMLImageElement>(
            '[data-testid="triage"] .viewer-img',
          )?.src;
          const t0 = performance.now();
          const check = () => {
            const img = document.querySelector<HTMLImageElement>(
              '[data-testid="triage"] .viewer-img',
            );
            if (img && img.src !== before && img.complete && img.naturalWidth > 0)
              resolve(performance.now() - t0);
            else requestAnimationFrame(check);
          };
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          requestAnimationFrame(check);
        }),
    );
    times.push(Math.round(ms));
  }
  times.sort((a, b) => a - b);
  console.log(`triage next image: ${times.join(', ')} ms`);
  expect(times[Math.floor(times.length * 0.9)]!).toBeLessThan(100);
});

test('select all ~100k and add a tag: the page stays responsive and shows progress', async ({
  page,
}) => {
  await signIn(page);
  const timeline = page.getByTestId('timeline');
  await timeline.locator('.cell img').first().waitFor();
  const longTasks = await watchLongTasks(page);
  await timeline.focus(); // as after clicking into the grid
  const t0 = Date.now();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.getByTestId('selection-count')).toContainText(/\d{2,3},\d{3}/);
  const selectMs = Date.now() - t0;
  const bar = page.getByTestId('bulk-bar');
  const tag = `perf${Date.now() % 100000}`;
  await bar.getByRole('button', { name: 'Tag' }).click();
  await bar.locator('input[aria-label="Tag"]').fill(tag);
  await bar.locator('input[aria-label="Tag"]').press('Enter');
  // Progress shows while the server works, and the grid still scrolls.
  await expect(page.getByTestId('toast').filter({ hasText: 'Updating' })).toBeVisible();
  await timeline.evaluate((el) => el.scrollBy(0, 5000));
  await expect(timeline.locator('.cell img').first()).toBeVisible();
  const done = page.getByTestId('toast').filter({ hasText: tag });
  await expect(done).toBeVisible({ timeout: 60_000 });
  const totalMs = Date.now() - t0;
  const tasks = await longTasks();
  console.log(
    `select all: ${selectMs} ms; tag applied after ${totalMs} ms; longest frame gap or task ${Math.max(0, ...tasks)} ms`,
  );
  expect(selectMs).toBeLessThan(1000);
  expect(Math.max(0, ...tasks)).toBeLessThan(200);
  await done.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByTestId('toast').filter({ hasText: 'Undone' })).toBeVisible({
    timeout: 60_000,
  });
});
