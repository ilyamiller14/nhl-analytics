import { test } from '@playwright/test';

/** UI audit: visit every route at two viewports and capture geometry +
 *  screenshots so we can review what fits / overflows. */
const ROUTES = [
  { path: '/', name: 'home' },
  { path: '/teams', name: 'teams' },
  { path: '/team/EDM', name: 'team-edm' },
  { path: '/player/8478402', name: 'player-mcdavid' },     // McDavid
  { path: '/player/8480023?tab=card', name: 'player-card' }, // Robert Thomas
  { path: '/compare', name: 'compare' },
  { path: '/advanced', name: 'advanced' },
  { path: '/attack-dna/player/8478402', name: 'attack-dna-player' },
  { path: '/attack-dna/team/EDM', name: 'attack-dna-team' },
  { path: '/trends', name: 'trends' },
  { path: '/glossary', name: 'glossary' },
];

const VIEWPORTS = [
  { name: 's23', width: 360, height: 780 },
  { name: 'laptop', width: 1440, height: 900 },
];

for (const vp of VIEWPORTS) {
  for (const route of ROUTES) {
    test(`audit ${vp.name} ${route.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`http://localhost:5174${route.path}`);
      // Wait for a meaningful element on each route or a fixed timeout.
      await page.waitForTimeout(2500);
      // Detect horizontal page overflow (the #1 symptom of a UI bug
      // missed in development).
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return {
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
          overflows: doc.scrollWidth > doc.clientWidth,
        };
      });
      console.log(`${vp.name}/${route.name} overflow:`, JSON.stringify(overflow));
      await page.screenshot({
        path: `/tmp/audit/${vp.name}/${route.name}.png`,
        fullPage: false,
      });
    });
  }
}
