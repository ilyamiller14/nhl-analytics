import { test } from '@playwright/test';

test('Robert Thomas share card visual check', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('http://localhost:5174/player/8480023?tab=card');
  await page.waitForSelector('.player-analytics-card', { timeout: 30000 });
  await page.waitForSelector('.player-analytics-card .share-war-breakdown svg', { timeout: 30000 });
  await page.waitForSelector('.war-history-strip', { timeout: 30000 });
  // Heatmap takes longer — depends on PBP fetch + shot KDE. Wait until
  // either the spatial panel SVG renders or 12s elapse.
  await page.waitForSelector('.share-spatial-panel svg', { timeout: 12000 }).catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.war-history-strip .wh-empty'), { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const card = page.locator('.player-analytics-card').first();
  await card.screenshot({ path: '/tmp/share-card-laptop.png' });
  // Sanity-log: which blocks rendered, and what classes they carry
  const blocks = await page.$$eval('.share-sidebar-stack > *', els =>
    els.map(e => ({ class: e.className, tag: e.tagName }))
  );
  console.log('sidebar blocks:', JSON.stringify(blocks, null, 2));
  const spatialPresent = await page.locator('.share-spatial-panel').count();
  console.log('share-spatial-panel count:', spatialPresent);
  const stackBox = await page.locator('.player-analytics-card .share-sidebar-stack').first().boundingBox();
  const dnaBox = await page.locator('.player-analytics-card .share-sidebar-stack .share-dna-slot').first().boundingBox();
  const heatmapBox = await page.locator('.player-analytics-card .share-sidebar-stack .share-spatial-panel').first().boundingBox();
  const trendBox = await page.locator('.player-analytics-card .share-sidebar-stack .share-sidebar-trend').first().boundingBox();
  const cardBox = await card.boundingBox();
  const previewBox = await page.locator('.card-preview').first().boundingBox();
  console.log('preview wrapper:', previewBox);
  console.log('card:', cardBox);
  console.log('stack:', stackBox);
  console.log('dna:', dnaBox);
  console.log('heatmap:', heatmapBox);
  console.log('trend:', trendBox);
});

test('Robert Thomas share card mobile', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 851 });
  await page.goto('http://localhost:5174/player/8480023?tab=card');
  await page.waitForSelector('.player-analytics-card', { timeout: 30000 });
  await page.waitForSelector('.player-analytics-card .share-war-breakdown svg', { timeout: 30000 });
  await page.waitForTimeout(2500);
  const card = page.locator('.player-analytics-card').first();
  await card.screenshot({ path: '/tmp/share-card-mobile.png' });
});
