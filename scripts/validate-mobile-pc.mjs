import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');
const OUTPUT_DIR = '/Users/ilyamillwe/.gemini/antigravity-ide/brain/854b9694-1b08-43ed-884c-7cdbe33bf10b';

// Simple static SPA server
function createServer() {
  const mimeTypes = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
  };

  const server = http.createServer((req, res) => {
    let urlPath = req.url.split('?')[0];
    let filePath = path.join(DIST_DIR, urlPath);

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    // SPA fallback
    const indexHtml = path.join(DIST_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    fs.createReadStream(indexHtml).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(4173, () => resolve(server));
  });
}

async function run() {
  const server = await createServer();
  console.log('Static SPA server listening on http://localhost:4173');

  const browser = await chromium.launch({ headless: true });

  try {
    // 1. Mobile Galaxy S23 (360x780, DPR 3)
    const mobileContext = await browser.newContext({
      viewport: { width: 360, height: 780 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    });

    const mobilePage = await mobileContext.newPage();

    // Home on mobile
    await mobilePage.goto('http://localhost:4173/', { waitUntil: 'networkidle' });
    await mobilePage.waitForTimeout(1000);
    await mobilePage.screenshot({
      path: path.join(OUTPUT_DIR, 'mobile_home_s23.png'),
      fullPage: false,
    });
    console.log('Saved mobile_home_s23.png');

    // Player Profile on mobile (Overview tab)
    await mobilePage.goto('http://localhost:4173/player/8478402', { waitUntil: 'networkidle' });
    await mobilePage.waitForTimeout(1500);
    await mobilePage.screenshot({
      path: path.join(OUTPUT_DIR, 'mobile_player_overview_s23.png'),
      fullPage: false,
    });
    console.log('Saved mobile_player_overview_s23.png');

    // Player Profile on mobile (Advanced & WAR tab)
    await mobilePage.goto('http://localhost:4173/player/8478402?tab=advanced', { waitUntil: 'networkidle' });
    await mobilePage.waitForTimeout(1500);
    await mobilePage.screenshot({
      path: path.join(OUTPUT_DIR, 'mobile_player_advanced_s23.png'),
      fullPage: false,
    });
    console.log('Saved mobile_player_advanced_s23.png');

    // Team Profile on mobile
    await mobilePage.goto('http://localhost:4173/team/EDM', { waitUntil: 'networkidle' });
    await mobilePage.waitForTimeout(1500);
    await mobilePage.screenshot({
      path: path.join(OUTPUT_DIR, 'mobile_team_s23.png'),
      fullPage: false,
    });
    console.log('Saved mobile_team_s23.png');

    // 2. Desktop PC (1280x800, DPR 2)
    const desktopContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    const desktopPage = await desktopContext.newPage();

    // Home on desktop
    await desktopPage.goto('http://localhost:4173/', { waitUntil: 'networkidle' });
    await desktopPage.waitForTimeout(1000);
    await desktopPage.screenshot({
      path: path.join(OUTPUT_DIR, 'desktop_home.png'),
      fullPage: false,
    });
    console.log('Saved desktop_home.png');

    // Player profile on desktop
    await desktopPage.goto('http://localhost:4173/player/8478402', { waitUntil: 'networkidle' });
    await desktopPage.waitForTimeout(1500);
    await desktopPage.screenshot({
      path: path.join(OUTPUT_DIR, 'desktop_player_overview.png'),
      fullPage: false,
    });
    console.log('Saved desktop_player_overview.png');

    // Team profile on desktop
    await desktopPage.goto('http://localhost:4173/team/EDM', { waitUntil: 'networkidle' });
    await desktopPage.waitForTimeout(1500);
    await desktopPage.screenshot({
      path: path.join(OUTPUT_DIR, 'desktop_team.png'),
      fullPage: false,
    });
    console.log('Saved desktop_team.png');

  } finally {
    await browser.close();
    server.close();
  }
}

run().catch(console.error);
