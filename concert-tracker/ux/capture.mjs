// Screenshots + page metrics + an axe-core accessibility scan of one or more pages.
//
//   npm run ux:capture                        # home page, every viewport
//   npm run ux:capture -- /calendar           # another page
//   npm run ux:capture -- / /map /login       # several: one folder per page in UX_OUT
//   UX_VIEWPORTS=desktop-1440,mobile-390 npm run ux:capture
//   UX_COLOR=dark npm run ux:capture          # the dark theme (default light)
//
// Writes <viewport>-fold.png, <viewport>-full.png, metrics.json, axe.json to UX_OUT.
// /login is captured signed out, every other page signed in.
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
import { BASE, OUT, VIEWPORTS, launchLoggedIn, newContext, fullPageShot, loadLazyImages, sleep } from './lib.mjs';

const routes = process.argv.length > 2 ? process.argv.slice(2) : ['/'];
const names = process.env.UX_VIEWPORTS ? process.env.UX_VIEWPORTS.split(',') : Object.keys(VIEWPORTS);
// axe runs on a desktop and a phone layout when they're requested, else on the first viewport.
const axeOn = ['desktop-1440', 'mobile-390'].filter((n) => names.includes(n));
if (!axeOn.length) axeOn.push(names[0]);

const { browser, state } = await launchLoggedIn();
let problems = 0;

for (const route of routes) {
  const dir = routes.length === 1 ? OUT : path.join(OUT, route.replace(/^\/+|\/+$/g, '').replace(/[^\w-]+/g, '_') || 'home');
  fs.mkdirSync(dir, { recursive: true });
  const metrics = { url: `${BASE}${route}`, takenAt: new Date().toISOString(), viewports: {} };
  const axeResults = {};

  for (const name of names) {
    const ctx = await newContext(browser, route.startsWith('/login') ? undefined : state, name);
    const page = await ctx.newPage();
    const t0 = Date.now();
    const resp = await page.goto(`${BASE}${route}`, { waitUntil: 'load' });
    // A page that keeps polling (or loads map tiles) may never go idle: settle for 10 s.
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    const loadMs = Date.now() - t0;
    // The Next.js dev indicator covers a corner of the page; it isn't part of the app.
    await page.addStyleTag({ content: 'nextjs-portal{display:none}' });
    await sleep(800);
    await page.screenshot({ path: path.join(dir, `${name}-fold.png`) });

    const m = await page.evaluate(() => {
      const imgs = [...document.images];
      const nav = performance.getEntriesByType('navigation')[0];
      const bytes = performance.getEntriesByType('resource').reduce((s, e) => s + (e.transferSize || 0), 0) + (nav?.transferSize || 0);
      return {
        scrollHeight: document.documentElement.scrollHeight,
        screens: +(document.documentElement.scrollHeight / innerHeight).toFixed(1),
        // Wider than the screen: the page scrolls sideways.
        overflowX: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
        domNodes: document.getElementsByTagName('*').length,
        images: imgs.length,
        transferKB: Math.round(bytes / 1024),
      };
    });
    metrics.viewports[name] = { status: resp.status(), loadMs, ...m };

    // Metrics above are for the first load; now load every lazy image for the full shot.
    await loadLazyImages(page);
    await fullPageShot(page, path.join(dir, `${name}-full.png`));

    if (axeOn.includes(name)) {
      const axe = await new AxeBuilder({ page }).exclude('nextjs-portal').analyze();
      axeResults[name] = axe.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.length,
        sample: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
      }));
      problems += axe.violations.length;
    }
    await ctx.close();
  }

  fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(metrics, null, 2));
  fs.writeFileSync(path.join(dir, 'axe.json'), JSON.stringify(axeResults, null, 2));
  for (const name of names) {
    const v = metrics.viewports[name];
    const axe = axeResults[name] ? ` · axe: ${axeResults[name].map((r) => `${r.id}×${r.nodes}`).join(', ') || 'clean'}` : '';
    console.log(`${route}  ${name}  ${v.status}  ${v.screens} screens  ${v.transferKB} KB${v.overflowX ? `  OVERFLOWS by ${v.overflowX}px` : ''}${axe}`);
  }
}

console.log(`\n${problems} axe rule violations; written to ${OUT}`);
await browser.close();
