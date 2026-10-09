import { test } from '@playwright/test';

/** Reproduce the three reported bugs at S23 viewport. */
const S23 = { width: 360, height: 780 };
const LAPTOP = { width: 1440, height: 900 };

test.skip('S23: comparison panel overflow with 2 players (legacy probe)', async ({ page }) => {
  await page.setViewportSize(S23);
  await page.goto('http://localhost:5174/advanced');
  await page.waitForSelector('.deep-table tbody tr', { timeout: 30000 });
  await page.waitForTimeout(1500);

  // Pick the first two skater rows' checkboxes.
  const checkboxes = page.locator('.deep-cmp-cell input[type="checkbox"]');
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await page.waitForSelector('.cmp-card', { timeout: 10000 });
  await page.waitForTimeout(500);

  // Capture page-level screenshot for visual inspection.
  await page.screenshot({ path: '/tmp/probe/s23-cmp-page.png', fullPage: true });

  // Capture viewport-only screenshot to see what user sees without scrolling.
  await page.screenshot({ path: '/tmp/probe/s23-cmp-viewport.png' });

  // Geometry: card vs viewport.
  const card = await page.locator('.cmp-card').boundingBox();
  const wrap = await page.locator('.cmp-table-wrap').boundingBox();
  const table = await page.locator('.cmp-table').boundingBox();
  const html = await page.locator('html').boundingBox();
  console.log('viewport:', S23);
  console.log('html:', html);
  console.log('cmp-card:', card);
  console.log('cmp-table-wrap:', wrap);
  console.log('cmp-table:', table);
});

test('S23: sticky column bg on horizontal scroll', async ({ page }) => {
  await page.setViewportSize(S23);
  await page.goto('http://localhost:5174/advanced');
  await page.waitForSelector('.deep-table tbody tr', { timeout: 30000 });
  await page.waitForTimeout(1500);

  // Scroll the table horizontally to the right.
  await page.evaluate(() => {
    const wrap = document.querySelector('.deep-table-wrap') as HTMLElement | null;
    if (wrap) wrap.scrollLeft = 400;
  });
  await page.waitForTimeout(400);

  await page.screenshot({ path: '/tmp/probe/s23-scroll.png' });

  // Diagnostic: dump every td in the first body row with its computed
  // position so we see exactly which columns are bleeding through.
  const cells = await page.evaluate(() => {
    const tr = document.querySelector('.deep-table tbody tr') as HTMLElement | null;
    if (!tr) return [];
    return Array.from(tr.children).map((td, i) => {
      const el = td as HTMLElement;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        i,
        cls: el.className,
        text: (el.textContent || '').trim().slice(0, 30),
        x: Math.round(r.x),
        w: Math.round(r.width),
        position: cs.position,
        bg: cs.backgroundColor,
        zIndex: cs.zIndex,
      };
    });
  });
  console.log(JSON.stringify(cells, null, 2));

  // Geometry of sticky cells.
  const stickyData = await page.evaluate(() => {
    const rank = document.querySelector('.deep-table tbody td.deep-rank') as HTMLElement | null;
    const cmp = document.querySelector('.deep-table tbody td.deep-cmp-cell') as HTMLElement | null;
    const name = document.querySelector('.deep-table tbody td.deep-name') as HTMLElement | null;
    const wrap = document.querySelector('.deep-table-wrap') as HTMLElement | null;
    const inspect = (el: HTMLElement | null) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return {
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
        position: cs.position,
        left: cs.left,
        zIndex: cs.zIndex,
        background: cs.backgroundColor,
      };
    };
    return {
      scrollLeft: wrap?.scrollLeft,
      rank: inspect(rank),
      cmp: inspect(cmp),
      name: inspect(name),
    };
  });
  console.log(JSON.stringify(stickyData, null, 2));
});

test('Laptop: deep-analytics horizontal scroll', async ({ page }) => {
  await page.setViewportSize(LAPTOP);
  await page.goto('http://localhost:5174/advanced');
  await page.waitForSelector('.deep-table tbody tr', { timeout: 30000 });
  await page.waitForTimeout(1500);
  // Scroll the table horizontally.
  await page.evaluate(() => {
    const wrap = document.querySelector('.deep-table-wrap') as HTMLElement | null;
    if (wrap) wrap.scrollLeft = 400;
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: '/tmp/probe/laptop-scroll.png' });
});
