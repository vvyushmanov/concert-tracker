/*
 * image-crawl.js — whole crawls with the real Electron, inside the agent's image, against a
 * stand-in for the site and for the web app. The unit tests have a fake window that emits what
 * we believe Electron emits; this is where a new Electron shows that it still does.
 *
 *   docker run --rm --network none --shm-size=512m --tmpfs /data:uid=1000,gid=1000 \
 *     -v "$PWD/test:/test:ro" agent:ci node /test/image-crawl.js [new|known|forgotten ...]
 *
 * Each word is one start of the agent with the profile in /data, one after another (default: new known):
 *   new       — an empty profile: the site wants a sign-in, which the agent does by itself. One page
 *               answers 503 first, another breaks the connection.
 *   known     — a restart: the site must get back the cookies and the localStorage it has set.
 *   forgotten — the same, but the site has dropped the session: the agent signs in with the saved login.
 *               Only as the last one: `known` expects the first session.
 *
 * Does an update of Electron keep the profile? Use a folder of yours as /data (`-v "$PWD/profile:/data"`):
 * `new` in the old image, then `known forgotten` in the new one. The other way round: can it be undone?
 *
 * The real site is never asked: every host name leads to the stand-in, network or not.
 */
const assert = require('assert');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');

const SITE_PORT = 8443;
const APP_PORT = 3000;
const LOGIN = { email: 'agent@example.com', password: 'a "quoted" pass\\word' };
const USER_DATA = '/data/config/concerts-metal-browser-poc';
const RUN_TIMEOUT_MS = 180000;

let failed = 0;
function check(ok, msg) {
  if (!ok) failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${msg}`);
}
function same(got, want, msg) {
  try { assert.deepStrictEqual(got, want); check(true, msg); } catch {
    check(false, `${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
  }
}

// ── the site ──────────────────────────────────────────────────────────────
// A listing the way concerts-metal.com marks it up (what EXTRACTOR in scraper.js reads).
function event(n, { festival = false } = {}) {
  const meta = (prop, value) => `<meta itemprop="${prop}" content="${value}">`;
  return `<div itemscope itemtype="https://schema.org/MusicEvent">
    ${meta('name', `Band ${n} &amp; Süßer Tod`)}${meta('startDate', '2031-05-01')}${festival ? meta('endDate', '2031-05-03') : ''}
    ${meta('image', `https://en.concerts-metal.com/images/${n}.jpg`)}
    <a itemprop="url" href="/concert_-_Band_${n}-${n}.html">Band ${n}</a>
    <div itemprop="location" itemscope itemtype="https://schema.org/Place">${meta('name', `Club ${n}`)}
      <div itemprop="address" itemscope itemtype="https://schema.org/PostalAddress">
        ${meta('addressLocality', 'Tbilisi')}${meta('addressCountry', 'Georgia')}${meta('postalCode', '0100')}</div></div>
    <div itemprop="performer" itemscope itemtype="https://schema.org/MusicGroup">${meta('name', `Band ${n}`)}</div>
    <div itemprop="performer" itemscope itemtype="https://schema.org/MusicGroup">${meta('name', 'Süßer Tod')}</div>
    <div itemprop="organizer" itemscope itemtype="https://schema.org/Organization">${meta('name', 'Promoter')}${meta('url', 'https://promoter.example/')}</div>
    <span itemprop="offers" itemscope itemtype="https://schema.org/Offer"><a itemprop="url" href="https://tickets.example/${n}">Tickets</a>
      ${meta('price', '40')}${meta('priceCurrency', 'GEL')}</span>
  </div>`;
}
function concert(n, { festival = false } = {}) {
  return {
    event_name: `Band ${n} & Süßer Tod`,
    event_url: `https://en.concerts-metal.com/concert_-_Band_${n}-${n}.html`,
    date_start: '2031-05-01',
    date_end: festival ? '2031-05-03' : null,
    venue: `Club ${n}`, city: 'Tbilisi', country: 'Georgia', postal_code: '0100',
    performers: [`Band ${n}`, 'Süßer Tod'],
    image_url: `https://en.concerts-metal.com/images/${n}.jpg`,
    organizer: 'Promoter', organizer_url: 'https://promoter.example/',
    ticket_links: [{ vendor: 'Tickets', url: `https://tickets.example/${n}`, price: '40 GEL' }],
    _sourceCountry: 'ge',
  };
}
const LISTINGS = { '/next_ge_p1.html': event(1) + event(2, { festival: true }), '/next_ge_p2.html': event(3) };
const DELIVERED = [
  { source: 'ge p1', concerts: [concert(1), concert(2, { festival: true })] },
  { source: 'ge p2', concerts: [concert(3)] },
];
// These don't load at first. By time, not by count: Chromium repeats a broken request by itself.
const BLIPS = { '/next_ge_p2.html': '503', '/next_tr_p1.html': 'cut' };
const BLIP_MS = 4000;

let site; // what this start of the agent has met: see startSite()
function startSite(kind) {
  site = {
    session: kind === 'forgotten' ? 'second' : 'first',
    blips: kind === 'new',
    firstAsked: {}, signIns: [], cookiesAtStart: null, userAgent: null, found: null,
  };
}

// What the first page finds in the profile and in the browser. The sign-in, which comes after it,
// writes `member` again; keepalive, because the agent leaves the limit page at once.
const REPORT = `<script>fetch('/seen?member=' + localStorage.getItem('member')
  + '&webgl=' + !!document.createElement('canvas').getContext('webgl'), { keepalive: true })</script>`;
const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
function handleSite(req, res) {
  const url = new URL(req.url, 'https://en.concerts-metal.com');
  const cookies = Object.fromEntries((req.headers.cookie || '').split('; ').filter(Boolean).map((c) => c.split('=')));
  const html = (status, title, body, headers = {}) => res
    .writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }).end(page(title, body));

  if (url.pathname === '/seen') {
    site.found ??= Object.fromEntries(url.searchParams);
    res.writeHead(204).end();
  } else if (url.pathname === '/limit.html') {
    html(200, 'Limit', `You have seen enough pages for today. Sign in to go on.${REPORT}`);
  } else if (url.pathname === '/login.html' && req.method === 'POST') {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      const form = Object.fromEntries(new URLSearchParams(body));
      site.signIns.push(form);
      res.writeHead(303, {
        Location: '/u25849__Headbanger',
        // As the site has them: its PHP session ends with the browser, Cloudflare's cookie stays.
        'Set-Cookie': [
          `PHPSESSID=${site.session}; Path=/`,
          'cf_clearance=passed; Path=/; Domain=.concerts-metal.com; Max-Age=31536000; Secure; HttpOnly; SameSite=None; Partitioned',
        ],
      }).end();
    });
  } else if (url.pathname === '/login.html') {
    html(200, 'Login', `<form method="post"><input name="email" placeholder="E-mail">
      <input name="pass" type="password"><button type="submit">Login</button></form>`);
  } else if (url.pathname === '/u25849__Headbanger') {
    html(200, 'Headbanger', '<script>localStorage.setItem("member", "25849")</script>');
  } else if (/^\/next_[a-z]{2}_p\d+\.html$/.test(url.pathname)) {
    if (!site.cookiesAtStart) { site.cookiesAtStart = cookies; site.userAgent = req.headers['user-agent']; }
    if (cookies.PHPSESSID !== site.session) { res.writeHead(302, { Location: '/limit.html' }).end(); return; }
    const blip = site.blips && BLIPS[url.pathname];
    site.firstAsked[url.pathname] ??= Date.now();
    if (blip && Date.now() - site.firstAsked[url.pathname] < BLIP_MS) {
      if (blip === 'cut') req.socket.destroy(); else html(503, 'Unavailable', 'Try again later.');
      return;
    }
    // Past the end the site answers with a page without concerts.
    html(200, 'Concerts', (LISTINGS[url.pathname] || 'No concerts.') + REPORT);
  } else {
    html(404, 'Not found', '');
  }
}

// ── the web app ───────────────────────────────────────────────────────────
let delivered = [];
function handleApp(req, res) {
  const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (req.headers.authorization !== 'Bearer image-crawl') { json(401, { error: 'unauthorized' }); return; }
  if (req.url === '/api/ingest/countries') { json(200, { countries: ['ge', 'tr'] }); return; }
  let body = '';
  req.on('data', (d) => { body += d; }).on('end', () => {
    const { batchId, source, concerts } = JSON.parse(body);
    delivered.push({ source, concerts });
    json(202, { accepted: true, batchId });
  });
}

// ── the agent ─────────────────────────────────────────────────────────────
async function startAgent() {
  const child = spawn('/app/node_modules/.bin/electron', ['/app', '--no-sandbox',
    `--host-resolver-rules=MAP * 127.0.0.1:${SITE_PORT}`, '--ignore-certificate-errors',
  ], { env: { ...process.env, CM_RUN_ONCE: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { log += d; process.stdout.write(d); });
  // Not SIGTERM: the agent would save its profile and leave with 0, as after a good crawl.
  const timer = setTimeout(() => {
    console.log(`  ❌ still running after ${RUN_TIMEOUT_MS / 1000} s`);
    process.exit(1);
  }, RUN_TIMEOUT_MS);
  const code = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  return { code, log };
}

async function crawlOnce(kind) {
  console.log(`\n── ${kind} ──`);
  startSite(kind);
  delivered = [];
  if (kind === 'new') { // the settings as the Settings window saves them
    fs.mkdirSync(USER_DATA, { recursive: true });
    fs.writeFileSync(path.join(USER_DATA, 'agent-config.json'), JSON.stringify({
      ingestUrl: `http://127.0.0.1:${APP_PORT}/api/ingest`, ingestToken: 'image-crawl',
      loginEmail: LOGIN.email, loginPassword: LOGIN.password, maxPages: 0, runsPerDay: 0,
    }));
  }
  const { code, log } = await startAgent();
  const asked = site.cookiesAtStart || {};
  console.log(`  browser: ${site.userAgent}`);
  check(code === 0 && log.includes('[agent] profile saved — quitting'), 'the crawl ends, the profile is saved, the agent quits');
  same(delivered, DELIVERED, 'every page is delivered once, each field as the site shows it');
  check(log.includes('[agent] crawl totals: {"ge":3,"tr":0}') && !log.includes('[agent] ❌'), 'both countries are read to their end, without an error');
  if (kind === 'new') {
    check(log.includes("/next_ge_p2.html didn't load (HTTP 503)"), 'a 503 is seen, and the page asked for again');
    check(/\/next_tr_p1\.html didn't load \(ERR_\w+ \(-\d+\)\)/.test(log), 'a broken connection is seen, and the page asked for again');
  }
  const signIn = [{ email: LOGIN.email, pass: LOGIN.password }];
  same(site.signIns, kind === 'known' ? [] : signIn, kind === 'known' ? 'no sign-in: the site knows us' : 'one sign-in, with the saved login');
  const found = site.found || {};
  check(found.webgl === 'true', 'a page can use WebGL, also without a GPU');
  if (kind === 'new') return;
  same([asked.PHPSESSID, asked.cf_clearance], ['first', 'passed'], "the first request has the profile's cookies");
  same(found.member, '25849', "the site's localStorage is still there");
}

(async () => {
  const kinds = process.argv.length > 2 ? process.argv.slice(2) : ['new', 'known'];
  assert(kinds.every((k) => ['new', 'known', 'forgotten'].includes(k)), 'usage: image-crawl.js [new|known|forgotten ...]');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-crawl-'));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=en.concerts-metal.com',
    '-keyout', key, '-out', cert], { stdio: 'ignore' });
  https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, handleSite).listen(SITE_PORT, '127.0.0.1');
  http.createServer(handleApp).listen(APP_PORT, '127.0.0.1');
  const screen = spawn('Xvfb', [process.env.DISPLAY || ':99', '-nolisten', 'tcp'], { stdio: 'inherit' });
  await new Promise((r) => { setTimeout(r, 1000); });
  for (const kind of kinds) await crawlOnce(kind);
  screen.kill();
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
