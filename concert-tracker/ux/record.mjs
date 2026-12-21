// Walkthrough videos of the home page (desktop + mobile), saved as MP4 when
// ffmpeg is on PATH (WebM otherwise).
//
//   npm run ux:record
//
// Read-only: scrolls, filters by an artist, opens and closes a concert panel.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BASE, OUT, launchLoggedIn, newContext, smoothScroll, sleep } from './lib.mjs';

const CARD = 'article h3 button'; // the concert card's stretched title button

/** Open the nth concert card (or the last one if there are fewer); false if none. */
async function openCard(page, n) {
  const count = await page.locator(CARD).count();
  if (!count) return false;
  await page.locator(CARD).nth(Math.min(n, count - 1)).click();
  await sleep(1800);
  return true;
}

const flows = {
  // "What's on soon?" then "Is <artist> touring?" then open one concert.
  'desktop-1440': async (page) => {
    await page.mouse.move(900, 500);
    await sleep(1500);
    for (let i = 0; i < 8; i++) {
      await smoothScroll(page, 800);
      await sleep(500);
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
    await sleep(1500);
    const artistSelect = page.locator('select').first();
    const options = await artistSelect.locator('option').allTextContents();
    if (options.length > 1) {
      await artistSelect.selectOption({ label: options[Math.min(3, options.length - 1)] });
      await sleep(1800);
    }
    if (await openCard(page, 0)) {
      await page.mouse.move(1100, 600);
      await smoothScroll(page, 900);
      await sleep(1200);
      await page.getByLabel('Close').click();
      await sleep(800);
    }
  },
  'mobile-390': async (page) => {
    await sleep(1500);
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => window.scrollBy({ top: 700, behavior: 'smooth' }));
      await sleep(700);
    }
    if (await openCard(page, 12)) {
      await page.getByLabel('Close').click();
      await sleep(800);
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
    await sleep(1500);
    await page.locator('button[title="Open menu"]').click();
    await sleep(1500);
  },
};

const { browser, state } = await launchLoggedIn();
let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
}

for (const [name, flow] of Object.entries(flows)) {
  const dir = path.join(OUT, `video-${name}`);
  const ctx = await newContext(browser, state, name, { recordVideo: { dir } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await flow(page);
  const video = page.video();
  await ctx.close();
  const webm = await video.path();
  if (ffmpeg) {
    const mp4 = path.join(OUT, `${name}.mp4`);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-movflags', '+faststart', mp4]);
    fs.rmSync(webm, { force: true }); // only this run's file: UX_OUT may be reused
    try { fs.rmdirSync(dir); } catch { /* not empty: older recordings stay */ }
    console.log(mp4);
  } else {
    console.log(webm);
  }
}
await browser.close();
