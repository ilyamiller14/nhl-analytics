import { test, expect } from '@playwright/test';

/**
 * Regression: Robert Thomas (playerId 8480023) collides with Akil
 * Thomas in contracts-2025-26.json (both got 8480023 from the
 * lossy CapWages → NHL search resolution). Pre-fix, last-write-wins
 * in contractService.buildIndexes returned Akil's $775K for Robert's
 * profile, so the share-card hero stat read "$775K AAV" with a bogus
 * +$10.5M MKT SURPLUS. After "higher cap wins" + name verification
 * the lookup returns Robert's real $8.125M.
 */
test('Robert Thomas profile shows correct $8.125M cap hit', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('http://localhost:5174/player/8480023?tab=card');
  await page.waitForSelector('.player-analytics-card', { timeout: 30000 });
  await page.waitForTimeout(2000);

  // Hero strip displays AAV — capture the visible cap-hit line.
  const aavText = await page.locator('.player-analytics-card').textContent();
  expect(aavText).toBeTruthy();
  // Robert Thomas: $8,125,000 → "$8.1M" formatted, NOT "$775K"
  expect(aavText, 'Hero strip should show ~$8.1M AAV, not the colliding $775K imposter').toMatch(/\$8\.1M|\$8\.13M|\$8\.12M/);
  expect(aavText, 'Hero strip should NOT show $775K (the Akil Thomas collision)').not.toMatch(/\$775K AAV/);
});
