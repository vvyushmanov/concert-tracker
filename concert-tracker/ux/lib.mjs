// Shared helpers for the UX capture scripts (screenshots, videos, data dumps).
//
// Env:
//   UX_BASE_URL   app to capture (default http://homeserver, the k3s prod host)
//   UX_USER       login (default admin)
//   UX_PASSWORD   password (required; no default, so no credential lives in the repo)
//   UX_OUT        output folder (default ux/out/<UTC timestamp>)
//
// The scripts only read: they never click star / privacy / notes / settings.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export const BASE = (process.env.UX_BASE_URL || 'http://homeserver').replace(/\/$/, '');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
export const OUT = path.resolve(process.env.UX_OUT || path.join(import.meta.dirname, 'out', stamp));
fs.mkdirSync(OUT, { recursive: true });

export const VIEWPORTS = {
  'desktop-1920': { width: 1920, height: 1080 },
  'desktop-1440': { width: 1440, height: 900 },
  'laptop-1280': { width: 1280, height: 720 },
  'tablet-820': { width: 820, height: 1180 },
  'mobile-390': { width: 390, height: 844 },
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Launch Chromium and log in once; returns { browser, statePath }. */
export async function launchLoggedIn() {
  const password = process.env.UX_PASSWORD;
  if (!password) throw new Error('Set UX_PASSWORD (and UX_USER if not admin) to log in to ' + BASE);
  const browser = await chromium.launch();
  const statePath = path.join(OUT, 'state.json');
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill('input[name=username]', process.env.UX_USER || 'admin');
  await page.fill('input[name=password]', password);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 });
  await ctx.storageState({ path: statePath });
  await ctx.close();
  return { browser, statePath };
}

/** A logged-in context for a named viewport (mobile ones get touch + DPR 2). */
export async function newContext(browser, statePath, vpName, extra = {}) {
  const vp = VIEWPORTS[vpName];
  if (!vp) throw new Error(`unknown viewport ${vpName}; known: ${Object.keys(VIEWPORTS).join(', ')}`);
  const isMobile = vp.width < 600;
  return browser.newContext({
    viewport: vp,
    storageState: statePath,
    deviceScaleFactor: isMobile ? 2 : 1,
    isMobile,
    hasTouch: isMobile,
    ...extra,
  });
}

/** Full-page screenshot that survives very tall pages (Chromium caps the clip size). */
export async function fullPageShot(page, file, maxHeight = 6000) {
  try {
    await page.screenshot({ path: file, fullPage: true });
  } catch {
    const { width } = page.viewportSize();
    await page.screenshot({ path: file, fullPage: true, clip: { x: 0, y: 0, width, height: maxHeight } });
  }
}

/** Wheel-scroll in small steps so videos look like a person scrolling. */
export async function smoothScroll(page, dy, steps = 30) {
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, dy / steps);
    await sleep(25);
  }
}
