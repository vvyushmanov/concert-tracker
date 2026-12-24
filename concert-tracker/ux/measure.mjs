// What the concerts page costs (#12): the size of the page, the server's time, and how long a
// slow phone works on it. Against a production build, with ux:seed-many for a long list:
//
//   UX_BASE_URL=http://localhost:3000 UX_PASSWORD=test-admin npm run ux:measure -- "/" "/?view=tours"
//
// The phone: 390 px, a quarter of this machine's speed (UX_SLOWDOWN), a slow 4G line. Each number is
// the median of UX_RUNS (3) loads. "works" is when the buttons do (AppShell takes the early input).
import zlib from 'node:zlib';
import { chromium } from '@playwright/test';
import { BASE, newContext } from './lib.mjs';

// It sets a mark and takes it off again, so only here.
if (!['localhost', '127.0.0.1'].includes(new URL(BASE).hostname)) throw new Error('ux:measure is for a local test server only');

const routes = process.argv.length > 2 ? process.argv.slice(2) : ['/'];
const RUNS = Number(process.env.UX_RUNS ?? 3);
const rate = Number(process.env.UX_SLOWDOWN ?? 4);
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const kB = (n) => Math.round(n / 1024);
const browser = await chromium.launch();
const table = {};

for (const route of routes) {
  const ctx = await newContext(browser, undefined, 'mobile-390');
  // Without the form: it leads to a page whose made-up images nobody has.
  const { csrfToken } = await (await ctx.request.get(`${BASE}/api/auth/csrf`)).json();
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { csrfToken, username: 'admin', password: process.env.UX_PASSWORD } });
  await ctx.route('**/_next/image*', (r) => r.fulfill({ contentType: 'image/png', body: DOT }));

  const html = [];
  const server = [];
  let rsc;
  for (let i = 0; i < RUNS + 3; i++) {
    const t = performance.now();
    const body = await (await ctx.request.get(`${BASE}${route}`)).body();
    if (i >= 3) server.push(performance.now() - t); // the first ones warm it up
    html.push(body);
  }
  rsc = await (await ctx.request.get(`${BASE}${route}`, { headers: { RSC: '1' } })).body();

  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6e6 / 8) * 0.9, uploadThroughput: 750e3 / 8 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await page.addInitScript(() => {
      window.m = { long: 0, works: null };
      new PerformanceObserver((l) => l.getEntries().forEach((e) => (window.m.long += Math.max(0, e.duration - 50)))).observe({ type: 'longtask', buffered: true });
      const look = () => (document.readyState !== 'loading' && !window.earlyInput ? (window.m.works = performance.now()) : setTimeout(look, 10));
      setTimeout(look, 10);
    });
    await page.goto(`${BASE}${route}`, { waitUntil: 'load' });
    if (new URL(page.url()).pathname === '/login') throw new Error('not signed in: check UX_PASSWORD, and that the server has its database');
    await page.waitForFunction(() => window.m.works !== null);
    await page.waitForTimeout(1500);
    const first = await page.evaluate(() => ({
      paint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
      works: window.m.works,
      blocked: window.m.long,
      nodes: document.getElementsByTagName('*').length,
      rows: document.querySelectorAll('article').length,
    }));
    // From a tap to the screen that answers it.
    const tap = (selector) =>
      page.evaluate(async (s) => {
        const el = document.querySelector(s);
        const was = el.getAttribute('aria-pressed');
        const t = performance.now();
        el.click();
        while (el.getAttribute('aria-pressed') === was) {
          if (performance.now() - t > 20_000) throw new Error(`${s} did nothing`);
          await new Promise((r) => setTimeout(r, 4));
        }
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
        return performance.now() - t;
      }, selector);
    const taps = {};
    if (await page.$('[data-lens=saved]')) { // only the concerts page has them
      taps.lensOn = await tap('[data-lens=saved]');
      taps.lensOff = await tap('[data-lens=saved]');
      taps.mark = await tap('article [aria-label^="Interested: "]');
      await tap('article [aria-label^="Interested: "]');
      await page.waitForTimeout(300);
    }
    runs.push({ ...first, ...taps });
    await page.close();
  }
  await ctx.close();
  const of = (k) => Math.round(median(runs.map((r) => r[k])));
  const last = html[html.length - 1];
  table[route] = {
    'HTML kB': kB(last.length), 'gzip kB': kB(zlib.gzipSync(last).length), 'RSC kB': kB(rsc.length), 'RSC gzip kB': kB(zlib.gzipSync(rsc).length),
    'server ms': Math.round(median(server)), 'paint ms': of('paint'), 'works ms': of('works'), 'blocked ms': of('blocked'),
    nodes: of('nodes'), rows: of('rows'), 'lens on ms': of('lensOn'), 'lens off ms': of('lensOff'), 'mark ms': of('mark'),
  };
}
await browser.close();
console.table(table);
