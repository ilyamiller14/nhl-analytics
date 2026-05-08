import { test, expect } from '@playwright/test';

/**
 * Regression test for the v6.8 share-card layout. The first attempt at
 * stacking radar+heatmap into a sibling `bottom-card-extras` row pushed
 * the WAR breakdown to zero height because the card has aspect-ratio:
 * 1/1 and the new sibling content was taller than what fit. This test
 * navigates to a known skater's share card and asserts the WAR
 * breakdown SVG renders with non-zero height in the share card layout.
 */

const PLAYER = { id: 8480023, name: 'Robert Thomas' }; // also exercises the contract collision

const VIEWPORTS = [
  { name: 'laptop', width: 1440, height: 900 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'mobile', width: 393, height: 851 },
];

for (const vp of VIEWPORTS) {
  test(`WAR breakdown visible on ${vp.name} (${vp.width}×${vp.height})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto(`http://localhost:5174/player/${PLAYER.id}?tab=card`);
    await page.waitForSelector('.player-analytics-card', { timeout: 30000 });
    // Give the WARBreakdown SVG a moment to mount (warTables fetch).
    await page.waitForSelector('.player-analytics-card .share-war-breakdown svg', { timeout: 30000 });
    await page.waitForTimeout(1500);

    const breakdown = page.locator('.player-analytics-card .share-war-breakdown svg').first();
    const box = await breakdown.boundingBox();
    expect(box, `breakdown svg has no bounding box on ${vp.name}`).not.toBeNull();
    // The SVG must render with at least 100px of vertical space — anything
    // below that means the layout has squeezed it down to nothing.
    expect(box!.height, `breakdown svg height on ${vp.name} is ${box!.height}px (expected ≥ 100px)`).toBeGreaterThanOrEqual(100);
    // It also needs reasonable width to display its 9 component bars.
    expect(box!.width, `breakdown svg width on ${vp.name} is ${box!.width}px (expected ≥ 200px)`).toBeGreaterThanOrEqual(200);
  });
}
