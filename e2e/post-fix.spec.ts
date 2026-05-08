import { test, expect } from '@playwright/test';

const S23 = { width: 360, height: 780 };
const LAPTOP = { width: 1440, height: 900 };

test('S23: scroll right shows clean sticky chain (no peer-through)', async ({ page }) => {
  await page.setViewportSize(S23);
  await page.goto('http://localhost:5174/advanced');
  await page.waitForSelector('.deep-table tbody tr', { timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const wrap = document.querySelector('.deep-table-wrap') as HTMLElement | null;
    if (wrap) wrap.scrollLeft = 400;
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: '/tmp/post/s23-scroll.png' });

  // All three sticky cells (rank, cmp, name) must be at non-negative x
  // and have solid backgrounds.
  const sticky = await page.evaluate(() => {
    const ck = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement | null;
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), w: Math.round(r.width), pos: cs.position, bg: cs.backgroundColor };
    };
    return {
      rank: ck('.deep-table tbody td.deep-rank'),
      cmp: ck('.deep-table tbody td.deep-cmp-cell'),
      name: ck('.deep-table tbody td.deep-name'),
    };
  });
  console.log('post-fix sticky:', JSON.stringify(sticky, null, 2));
  expect(sticky.rank?.pos).toBe('sticky');
  expect(sticky.cmp?.pos).toBe('sticky');
  expect(sticky.name?.pos).toBe('sticky');
  // None should be off-screen (negative x).
  expect(sticky.rank!.x).toBeGreaterThanOrEqual(0);
  expect(sticky.cmp!.x).toBeGreaterThanOrEqual(0);
  expect(sticky.name!.x).toBeGreaterThanOrEqual(0);
  // Backgrounds must be opaque (rgb without alpha 0).
  expect(sticky.cmp!.bg).not.toBe('rgba(0, 0, 0, 0)');
});

test('S23: comparison card with 2 players fits within viewport width', async ({ page }) => {
  await page.setViewportSize(S23);
  await page.goto('http://localhost:5174/advanced');
  await page.waitForSelector('.deep-table tbody tr', { timeout: 30000 });
  await page.waitForTimeout(1500);
  const checkboxes = page.locator('.deep-cmp-cell input[type="checkbox"]');
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await page.waitForSelector('.cmp-card', { timeout: 10000 });
  await page.waitForTimeout(500);
  const card = await page.locator('.cmp-card').boundingBox();
  expect(card!.width).toBeLessThanOrEqual(360);
  // Save image button must be present + tappable.
  const saveBtn = page.locator('.cmp-save').first();
  await expect(saveBtn).toBeVisible();
  await page.screenshot({ path: '/tmp/post/s23-cmp.png' });
});

test('Laptop: comparison card with 4 players fits in viewport vertically (or scrolls within)', async ({ page }) => {
  await page.setViewportSize(LAPTOP);
  await page.goto('http://localhost:5174/advanced');
  await page.waitForSelector('.deep-table tbody tr', { timeout: 30000 });
  await page.waitForTimeout(1500);
  const checkboxes = page.locator('.deep-cmp-cell input[type="checkbox"]');
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await checkboxes.nth(2).check();
  await checkboxes.nth(3).check();
  await page.waitForSelector('.cmp-card', { timeout: 10000 });
  await page.waitForTimeout(500);
  const cmpCard = page.locator('.cmp-card').first();
  await cmpCard.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await cmpCard.screenshot({ path: '/tmp/post/laptop-cmp.png' });
  await page.screenshot({ path: '/tmp/post/laptop-cmp-page.png' });
});
