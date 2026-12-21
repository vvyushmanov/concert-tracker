// Screenshots + page metrics + an axe-core accessibility scan of one page.
//
//   npm run ux:capture                 # home page, every viewport
//   npm run ux:capture -- /calendar    # another page
//   UX_VIEWPORTS=desktop-1440,mobile-390 npm run ux:capture
//
// Writes <viewport>-fold.png, <viewport>-full.png, metrics.json, axe.json to UX_OUT.
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { BASE, OUT, VIEWPORTS, launchLoggedIn, newContext, fullPageShot, loadLazyImages, sleep } from './lib.mjs';

const route = process.argv[2] || '/';
const names = process.env.UX_VIEWPORTS ? process.env.UX_VIEWPORTS.split(',') : Object.keys(VIEWPORTS);
// axe runs once: on desktop-1440 when it's requested, else on the first viewport.
const axeOn = names.includes('desktop-1440') ? 'desktop-1440' : names[0];

const { browser, state } = await launchLoggedIn();
const metrics = { url: `${BASE}${route}`, takenAt: new Date().toISOString(), viewports: {} };

for (const name of names) {
  const ctx = await newContext(browser, state, name);
  const page = await ctx.newPage();
  const t0 = Date.now();
  const resp = await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle' });
  const loadMs = Date.now() - t0;
  await sleep(800);
  await page.screenshot({ path: path.join(OUT, `${name}-fold.png`) });

  const m = await page.evaluate(() => {
    const imgs = [...document.images];
    const nav = performance.getEntriesByType('navigation')[0];
    const bytes = performance.getEntriesByType('resource').reduce((s, e) => s + (e.transferSize || 0), 0) + (nav?.transferSize || 0);
    return {
      scrollHeight: document.documentElement.scrollHeight,
      screens: +(document.documentElement.scrollHeight / innerHeight).toFixed(1),
      domNodes: document.getElementsByTagName('*').length,
      images: imgs.length,
      transferKB: Math.round(bytes / 1024),
    };
  });
  metrics.viewports[name] = { status: resp.status(), loadMs, ...m };

  // Metrics above are for the first load; now load every lazy image for the full shot.
  await loadLazyImages(page);
  await fullPageShot(page, path.join(OUT, `${name}-full.png`));

  if (name === axeOn) {
    const axe = await new AxeBuilder({ page }).analyze();
    const violations = axe.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.length,
      sample: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
    }));
    fs.writeFileSync(path.join(OUT, 'axe.json'), JSON.stringify(violations, null, 2));
  }
  await ctx.close();
}

fs.writeFileSync(path.join(OUT, 'metrics.json'), JSON.stringify(metrics, null, 2));
console.log(JSON.stringify(metrics, null, 2));
console.log(`\nwritten to ${OUT}`);
await browser.close();
