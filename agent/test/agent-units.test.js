/*
 * Unit tests for the agent's PURE-LOGIC modules — no Electron required.
 *   node test/agent-units.test.js
 *
 * Covers scheduler.nextRunAt (cadence math), scraper.buildPageUrl (URL shape),
 * ingestClient pushBatch/postConcerts guard clauses, and the crawl checkpoint
 * (crawlCheckpoint.js + crawl()'s resume hooks, on a fake window). Whole crawls with
 * the outbox, and the schedule, are in crawl-run.test.js. The Turnstile is a manual
 * Electron check; the HTTP path against the live route is covered separately
 * (ingest-client-live).
 */
const assert = require('assert');
const vm = require('vm');
const { nextRunAt } = require('../scheduler');
const { buildPageUrl, isListingUrl } = require('../scraper');
const { pushBatch, postConcerts, ackProblem } = require('../ingestClient');
const {
  isLoginUrl, isLimitUrl, loginUrlFor, isLoggedInProfileUrl, isSignedInLanding,
  buildLoginPageProbeScript, buildLoginAutofillScript,
} = require('../loginAutofill');
const { resolveCountry, countryName, allCountries, normalizeCountryState } = require('../countries');
const sessionCookies = require('../sessionCookies');
const agentMetrics = require('../metrics');
const { fakeWin } = require('./fakeWindow');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;
function check(cond, msg) {
  if (cond) { passed++; console.log(`  ✅ ${msg}`); }
  else { failed++; console.error(`  ❌ ${msg}`); }
}

(async () => {
  console.log('— scheduler.nextRunAt —');
  // Fixed reference: 2026-06-04T12:00:00 local.
  const now = new Date(2026, 5, 4, 12, 0, 0).getTime();

  const n2 = nextRunAt(now, { runsPerDay: 2, anchorHour: 9 });
  check(n2.getTime() > now, 'twice-daily: next run is strictly in the future');
  check(n2.getHours() === 21 && n2.getDate() === 4, 'twice-daily from 12:00: next slot is 21:00 same day');

  const n1 = nextRunAt(now, { runsPerDay: 1, anchorHour: 9 });
  check(n1.getHours() === 9 && n1.getDate() === 5, 'once-daily (anchor 9) from 12:00: next slot is 09:00 next day');

  const beforeAnchor = new Date(2026, 5, 4, 6, 0, 0).getTime(); // 06:00
  const n3 = nextRunAt(beforeAnchor, { runsPerDay: 2, anchorHour: 9 });
  check(n3.getHours() === 9 && n3.getDate() === 4, 'twice-daily from 06:00: next slot is 09:00 same day');

  check(
    nextRunAt(now, { runsPerDay: 2 }).getTime() === nextRunAt(now, { runsPerDay: 2 }).getTime(),
    'nextRunAt is deterministic for a fixed now'
  );
  check(
    nextRunAt(now, {}).getTime() > now,
    'defaults (no opts) still yield a future run'
  );

  console.log('\n— scheduler.onChange (state transitions, fixes stale "running…") —');
  {
    const { createScheduler } = require('../scheduler');
    const states = [];
    let release;
    const sched = createScheduler({
      runJob: () => new Promise((r) => { release = r; }),
      onChange: () => states.push(sched.isRunning()),
      log: () => {},
    });
    const p = sched.runNow();
    check(states[0] === true, 'onChange fired running=true at crawl start');
    release('ok');
    await p;
    check(states[states.length - 1] === false, 'onChange fired running=false at crawl end (clears "running…")');
  }

  console.log('\n— scraper.buildPageUrl —');
  check(buildPageUrl('ge', 2) === 'https://en.concerts-metal.com/next_ge_p2.html', 'builds ge p2 URL');
  check(buildPageUrl('fr', 1) === 'https://en.concerts-metal.com/next_fr_p1.html', 'builds fr p1 URL');

  console.log('\n— ingestClient.postConcerts guards —');
  async function throwsWith(fn, frag, msg) {
    try { await fn(); check(false, msg + ' (did not throw)'); }
    catch (e) { check(String(e.message).includes(frag), `${msg} (threw: "${e.message}")`); }
  }
  await throwsWith(() => postConcerts([], {}), 'ingestUrl not configured', 'missing url throws');
  await throwsWith(() => postConcerts([], { url: 'http://x' }), 'ingestToken not configured', 'missing token throws');
  await throwsWith(() => postConcerts('nope', { url: 'http://x', token: 't' }), 'must be an array', 'non-array payload throws');

  console.log('\n— ingestClient.ackProblem —');
  check(ackProblem({ accepted: true, batchId: 'r1-fr-p1', status: 'PENDING' }, 'r1-fr-p1') === null, 'the route\'s own reply for this batch is an acknowledgement');
  check(ackProblem({ accepted: true, batchId: 'auto-1' }, undefined) === null, 'no batchId sent: any accepted reply counts');
  check(/not an ingest acknowledgement/.test(ackProblem({ raw: '<!DOCTYPE html><title>Sign in</title>' }, 'r1-fr-p1')), 'an HTML page answering 200 is not an acknowledgement');
  check(/not an ingest acknowledgement/.test(ackProblem({}, 'r1-fr-p1')), 'JSON without accepted:true is not an acknowledgement');
  check(/acknowledged batch "other"/.test(ackProblem({ accepted: true, batchId: 'other' }, 'r1-fr-p1')), 'an acknowledgement of another batch is not one for this batch');
  {
    const http = require('http');
    const srv = http.createServer((req, res) => { req.resume(); res.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' }); res.end('<html>login</html>'); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${srv.address().port}/api/ingest`;
    await throwsWith(() => pushBatch([{}], { url, token: 't', batchId: 'r1-fr-p1', maxRetries: 0 }), 'not acknowledged', 'pushBatch rejects a 200 HTML page instead of reporting it delivered');
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }

  console.log('\n— ingestClient.pushBatch guards (fail fast, before any retry) —');
  await throwsWith(() => pushBatch([], {}), 'ingestUrl not configured', 'missing url throws');
  await throwsWith(() => pushBatch([], { url: 'http://x' }), 'ingestToken not configured', 'missing token throws');
  await throwsWith(() => pushBatch('nope', { url: 'http://x', token: 't' }), 'must be an array', 'non-array payload throws');

  console.log('\n— loginAutofill.isLoginUrl / isLimitUrl —');
  check(isLoginUrl('https://en.concerts-metal.com/login.html'), 'matches the en sign-in page');
  check(isLoginUrl('https://www.concerts-metal.com/login.html'), 'matches the www host');
  check(isLoginUrl('https://concerts-metal.com/login.html'), 'matches the bare domain');
  check(!isLoginUrl('https://evil.example/login.html'), 'rejects another site with the same path');
  check(!isLoginUrl('https://concerts-metal.com.evil.example/login.html'), 'rejects a look-alike host');
  check(!isLoginUrl('https://notconcerts-metal.com/login.html'), 'rejects a host that only ends with the name');
  check(!isLoginUrl('http://en.concerts-metal.com/login.html'), 'rejects plain http');
  check(!isLimitUrl('https://evil.example/limit.html'), 'isLimitUrl rejects another site');
  check(!isLoginUrl('https://en.concerts-metal.com/next_fr_p1.html'), 'rejects a listing page');
  check(!isLoginUrl('https://en.concerts-metal.com/login.html.foo'), 'rejects a non-login path that contains login.html');
  check(!isLoginUrl('not a url'), 'rejects a non-URL string');
  check(isLimitUrl('https://en.concerts-metal.com/limit.html'), 'isLimitUrl matches the limit page');
  check(!isLimitUrl('https://en.concerts-metal.com/login.html'), 'isLimitUrl rejects the login page');

  console.log('\n— loginAutofill.loginUrlFor (preserves origin) —');
  check(loginUrlFor('https://en.concerts-metal.com/limit.html') === 'https://en.concerts-metal.com/login.html', 'en limit → en login');
  check(loginUrlFor('https://www.concerts-metal.com/limit.html') === 'https://www.concerts-metal.com/login.html', 'www limit → www login (same host)');
  check(loginUrlFor('garbage') === 'https://en.concerts-metal.com/login.html', 'falls back to en host on a bad URL');
  check(loginUrlFor('https://evil.example/limit.html') === 'https://en.concerts-metal.com/login.html', 'never builds a sign-in URL on another site');

  console.log('\n— loginAutofill.isLoggedInProfileUrl —');
  check(isLoggedInProfileUrl('https://en.concerts-metal.com/u25849__Headbanger', 'u25849__Headbanger'), 'exact slug marker matches');
  check(isLoggedInProfileUrl('https://en.concerts-metal.com/u25849__Headbanger', 'u25849'), 'id-only marker matches');
  check(!isLoggedInProfileUrl('https://en.concerts-metal.com/u9999__Other', 'u25849'), 'different member id does not match the marker');
  check(isLoggedInProfileUrl('https://en.concerts-metal.com/u25849__Headbanger', ''), 'blank marker auto-detects any /u…__ profile');
  check(!isLoggedInProfileUrl('https://en.concerts-metal.com/next_fr_p1.html', ''), 'a listing page is not a profile');
  check(!isLoggedInProfileUrl('https://en.concerts-metal.com/limit.html', ''), 'the limit page is not a profile');

  console.log('\n— loginAutofill.isSignedInLanding —');
  const profile = 'https://en.concerts-metal.com/u25849__Headbanger';
  check(isSignedInLanding(profile, { mode: 'auto', marker: '' }), 'auto mode, on the profile page → carry on');
  check(isSignedInLanding(profile, { mode: 'fill', marker: 'u25849' }), 'fill mode, on our own profile → carry on');
  check(!isSignedInLanding(profile, { mode: 'off', marker: '' }), 'off mode never carries on by itself');
  check(!isSignedInLanding(profile, { mode: 'auto', marker: 'u9999' }), "someone else's profile is not our sign-in");
  check(!isSignedInLanding('https://en.concerts-metal.com/login.html', { mode: 'auto' }), 'still on the sign-in page → keep waiting');
  check(!isSignedInLanding('', { mode: 'auto' }), 'no URL → keep waiting');

  console.log('\n— loginAutofill.buildLoginPageProbeScript —');
  // Run the probe against a stub `document` so we can assert each classification
  // without a browser. Mirrors only the DOM calls the probe makes.
  function runProbe({ pwd = false, title = '', text = '', cfIframe = false, iframeCount = 0 } = {}) {
    const document = {
      title,
      body: { innerText: text },
      querySelector(sel) {
        if (sel.indexOf('password') >= 0) return pwd ? {} : null;
        if (sel.indexOf('iframe') >= 0) return cfIframe ? {} : null;
        return null;
      },
      querySelectorAll(sel) { return { length: sel.indexOf('iframe') >= 0 ? iframeCount : 0 }; },
    };
    return vm.runInNewContext(buildLoginPageProbeScript(), { document });
  }
  check(
    (() => { try { new vm.Script(buildLoginPageProbeScript()); return true; } catch { return false; } })(),
    'probe script is syntactically valid JS'
  );
  check(runProbe({ pwd: true }) === 'form', 'a password field present → "form"');
  // A real form wins even if challenge-ish words happen to be on the page.
  check(runProbe({ pwd: true, title: 'Just a moment…' }) === 'form', 'password field wins over challenge text → "form"');
  check(runProbe({ title: 'Just a moment...' }) === 'challenge', 'Cloudflare "Just a moment" title → "challenge"');
  check(runProbe({ text: 'Verifying you are human. This may take a few seconds.' }) === 'challenge', 'human-verification body text → "challenge"');
  check(runProbe({ cfIframe: true }) === 'challenge', 'a challenges.cloudflare.com iframe → "challenge"');
  check(runProbe({ text: '', iframeCount: 0 }) === 'blank', 'empty body, no iframe → "blank" (white screen → reload)');
  check(runProbe({ text: '', iframeCount: 1 }) === 'other', 'empty body but an iframe present → NOT blank (a live widget — never reload it)');
  check(runProbe({ text: 'Some other page with plenty of text here.' }) === 'other', 'a populated non-form, non-check page → "other"');

  console.log('\n— loginAutofill.buildLoginAutofillScript —');
  // Compiling (without running) proves the generated source is valid JS.
  check(
    (() => { try { new vm.Script(buildLoginAutofillScript('a@b.com', 'pw')); return true; } catch { return false; } })(),
    'generated script is syntactically valid JS'
  );
  // A password with quotes/backslashes/newlines must not break out of the string.
  const nasty = `x"';\n\\</script>`;
  const script = buildLoginAutofillScript('u@e.com', nasty);
  check(
    (() => { try { new vm.Script(script); return true; } catch { return false; } })(),
    'embeds a quote/backslash/newline-laden password without breaking syntax'
  );
  check(script.includes(JSON.stringify(nasty)), 'password is embedded via JSON.stringify (escaped)');
  check(
    (() => { try { new vm.Script(buildLoginAutofillScript('u@e.com', 'pw', true)); return true; } catch { return false; } })(),
    'submit-mode script is also syntactically valid JS'
  );
  // The page checks and the no-creds branch return before touching the DOM, so
  // they run in a sandbox with only window.location.
  const at = (href) => ({ window: { location: new URL(href) } });
  const SIGNIN = 'https://en.concerts-metal.com/login.html';
  check(
    vm.runInNewContext(buildLoginAutofillScript('u@e.com', 'pw', true), at('https://evil.example/login.html')) === 'wrong-page',
    'refuses to fill when the page has moved to another site'
  );
  check(
    vm.runInNewContext(buildLoginAutofillScript('u@e.com', 'pw', true), at('https://concerts-metal.com.evil.example/login.html')) === 'wrong-page',
    'refuses a look-alike host'
  );
  check(
    vm.runInNewContext(buildLoginAutofillScript('u@e.com', 'pw', true), at('http://en.concerts-metal.com/login.html')) === 'wrong-page',
    'refuses plain http'
  );
  check(
    vm.runInNewContext(buildLoginAutofillScript('u@e.com', 'pw', true), at('https://en.concerts-metal.com/next_fr_p2.html')) === 'wrong-page',
    'refuses a site page that is not the sign-in page'
  );
  check(
    vm.runInNewContext(buildLoginAutofillScript('', ''), at(SIGNIN)) === 'no-creds',
    'returns "no-creds" when both fields are empty'
  );
  check(
    vm.runInNewContext(buildLoginAutofillScript('', '', true), at(SIGNIN)) === 'no-creds',
    'returns "no-creds" with submit=true and empty creds'
  );

  console.log('\n— countries.resolveCountry (code OR name → canonical {code,name}) —');
  const rc = (input, code) => {
    const r = resolveCountry(input);
    check(r && r.code === code, `resolve(${JSON.stringify(input)}) → ${code} (got ${r ? r.code : 'null'})`);
  };
  rc('fr', 'fr');                 // a plain ISO code
  rc('FR', 'fr');                 // case-insensitive code
  rc('  ge  ', 'ge');             // trimmed code (Georgia, not Germany)
  rc('Germany', 'de');            // exact name
  rc('germany', 'de');            // case-insensitive name
  rc('Türkiye', 'tr');            // diacritic name
  rc('Turkey', 'tr');             // alias for the diacritic name
  rc('USA', 'us');                // alias
  rc('United Kingdom', 'gb');     // multi-word name → canonical gb (not the CLDR alias uk)
  rc('uk', 'gb');                 // the alias 'uk' canonicalises to gb
  rc('Switzer', 'ch');            // unambiguous prefix
  check(resolveCountry('zz') === null, 'resolve("zz") → null (junk 2-letter, no spurious substring match)');
  check(resolveCountry('notacountry') === null, 'resolve("notacountry") → null');
  check(resolveCountry('') === null, 'resolve("") → null');
  check(resolveCountry('dd') === null, 'resolve("dd") → null (deprecated East-Germany code is denied)');

  console.log('\n— countries.countryName / allCountries —');
  check(countryName('de') === 'Germany', 'countryName("de") → Germany');
  check(countryName('zz') === 'ZZ', 'countryName(unknown) → upper-cased code');
  const all = allCountries();
  check(all.length > 200, `allCountries() returns the full set (${all.length})`);
  check(all.every((c, i) => i === 0 || all[i - 1].name.localeCompare(c.name) <= 0), 'allCountries() is sorted by name');
  check(!all.some((c) => ['dd', 'uk', 'su', 'zz', 'eu'].includes(c.code)), 'allCountries() excludes deprecated/special codes');

  console.log('\n— countries.normalizeCountryState (active codes ⊆ roster) —');
  {
    // Legacy config: only `countries`, no roster → roster derived, all active.
    const a = normalizeCountryState(['fr', 'ge', 'de', 'tr'], undefined);
    check(JSON.stringify(a.countries) === JSON.stringify(['fr', 'ge', 'de', 'tr']), 'legacy: active codes preserved in order');
    check(a.countryRoster.length === 4 && a.countryRoster.every((e) => e.code && e.name), 'legacy: roster derived from active codes with names filled');

    // De-selected entry: in the roster but NOT active → kept, not crawled.
    const b = normalizeCountryState(['fr'], [{ code: 'fr', name: 'France' }, { code: 'de', name: 'Germany' }]);
    check(JSON.stringify(b.countries) === JSON.stringify(['fr']), 'de-selected: only the active code is in countries');
    check(b.countryRoster.length === 2, 'de-selected: roster still holds the skipped country');

    // An active code missing from the roster is force-added (invariant repair).
    const c = normalizeCountryState(['fr', 'ge'], [{ code: 'fr', name: 'France' }]);
    check(c.countryRoster.some((e) => e.code === 'ge'), 'active code absent from roster is added to it');

    // Dedupe + lower-case both fields.
    const d = normalizeCountryState(['FR', 'fr'], [{ code: 'FR', name: 'France' }, { code: 'fr' }]);
    check(d.countries.length === 1 && d.countries[0] === 'fr', 'duplicate/upper-case active codes collapse to one lower-case');
    check(d.countryRoster.length === 1, 'duplicate roster codes collapse to one');
  }


  console.log('— scraper.isListingUrl —');
  check(isListingUrl('https://en.concerts-metal.com/next_ge_p1.html'), 'listing page is recognised');
  check(isListingUrl('https://en.concerts-metal.com/next_fr_p12.html'), 'any country and page number');
  check(!isListingUrl('https://en.concerts-metal.com/check_bot.html'), 'the check page is not a listing');
  check(!isListingUrl('https://en.concerts-metal.com/login.html'), 'the sign-in page is not a listing');
  check(!isListingUrl('https://evil.example/next_ge_p1.html'), 'another site is not a listing');
  check(!isListingUrl('not a url'), 'garbage is not a listing');

  console.log('— sessionCookies —');
  {
    const { pickSessionCookies, toSetDetails, parseSaved, save, restore, FILE_NAME, MAX_AGE_MS } = sessionCookies;
    const php = { name: 'PHPSESSID', value: 'abc', domain: 'en.concerts-metal.com', hostOnly: true, path: '/', secure: true, httpOnly: false, session: true, sameSite: 'unspecified' };
    const ui = { name: 'ui', value: '1', domain: '.concerts-metal.com', hostOnly: false, path: '/', secure: true, httpOnly: false, session: true, sameSite: 'lax' };
    const clearance = { name: 'cf_clearance', value: 'x', domain: '.concerts-metal.com', hostOnly: false, path: '/', secure: true, httpOnly: true, session: false, expirationDate: 1e10 };
    const other = { name: 'sid', value: 'y', domain: 'example.com', hostOnly: true, path: '/', secure: true, session: true };
    const lookalike = { name: 'sid', value: 'z', domain: 'evilconcerts-metal.com', hostOnly: true, path: '/', session: true };

    const picked = pickSessionCookies([php, ui, clearance, other, lookalike]).map((c) => c.name);
    check(picked.join(',') === 'PHPSESSID,ui', 'picks only session cookies of concerts-metal.com and its subdomains');

    const d1 = toSetDetails(php);
    check(d1.url === 'https://en.concerts-metal.com/' && !('domain' in d1), 'host-only cookie: URL of its host, no domain (stays host-only)');
    check(!('expirationDate' in d1) && !('sameSite' in d1), 'restored without expiry (still a session cookie), unspecified SameSite left out');
    const d2 = toSetDetails(ui);
    check(d2.domain === '.concerts-metal.com' && d2.url === 'https://concerts-metal.com/' && d2.sameSite === 'lax', 'domain cookie keeps its domain and SameSite');

    const now = 1_800_000_000_000;
    check(parseSaved(JSON.stringify({ savedAt: now - 60_000, cookies: [php, clearance] }), now).cookies.length === 1, 'fresh file: restores the session cookies only');
    check(parseSaved(JSON.stringify({ savedAt: now - MAX_AGE_MS - 1, cookies: [php] }), now).reason === 'too old', 'stale file is not restored');
    check(parseSaved('{oops', now).reason === 'unreadable', 'broken file is ignored, not thrown');

    // Round trip through a temp dir with a fake cookie store.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sc-'));
    const setCalls = [];
    const store = { get: async () => [php, ui, clearance, other], set: async (d) => { setCalls.push(d); } };
    const saved = await save(store, dir, now);
    const mode = fs.statSync(path.join(dir, FILE_NAME)).mode & 0o777;
    check(saved.join(',') === 'PHPSESSID,ui' && mode === 0o600, 'save writes the site session cookies to a 0600 file');
    const r = await restore(store, dir, now + 5_000);
    check(r.reason === 'ok' && setCalls.length === 2 && setCalls[0].name === 'PHPSESSID', 'restore puts them back into the store');
    const none = await restore(store, fs.mkdtempSync(path.join(os.tmpdir(), 'agent-sc-')), now);
    check(none.reason === 'none saved' && none.names.length === 0, 'no saved file: nothing restored, no error');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('— scheduler.runNow(opts) —');
  {
    const { createScheduler } = require('../scheduler');
    const seen = [];
    let release;
    const sched = createScheduler({
      runJob: (opts) => { seen.push(opts); return new Promise((r) => { release = r; }); },
      log: () => {},
    });
    const p = sched.runNow({ resume: { runId: 'r1' } });
    check(seen.length === 1 && seen[0].resume.runId === 'r1', 'runNow(opts) hands opts to runJob (resume goes through the scheduler)');
    await sched.runNow();
    check(seen.length === 1, 'a second runNow while the resumed crawl runs is ignored (same no-overlap guard)');
    release('ok');
    await p;
    check(!sched.isRunning(), 'guard released after the resumed crawl');
  }

  console.log('— crawlCheckpoint: create / pageAccepted / countryDone —');
  {
    const ckp = require('../crawlCheckpoint');
    const T = 1_800_000_000_000;
    const H = 3600 * 1000;
    const c0 = ckp.create({ runId: 'run-1', countries: ['fr', 'ge', 'de'], maxPages: 10, now: T });
    check(ckp.invalidReason(c0) === null, 'a new checkpoint is valid');
    check(c0.cc === 'fr' && c0.nextPage === 1, 'a new checkpoint starts at the first country, p1');

    const c1 = ckp.pageAccepted(c0, { cc: 'fr', page: 1, total: 20, count: 20, now: T + 1000 });
    const c2 = ckp.pageAccepted(c1, { cc: 'fr', page: 2, total: 40, count: 20, now: T + 2000 });
    check(c2.cc === 'fr' && c2.nextPage === 3 && c2.totals.fr === 40 && c2.counters.queued === 40 && c2.counters.batches === 2, 'after fr p2 is accepted: continue at fr p3, totals and counters kept');
    check(c0.nextPage === 1 && c1.nextPage === 2, 'steps return new objects, never mutate the old ones');

    const c3 = ckp.countryDone(c2, { cc: 'fr', total: 40, now: T + 3000 });
    check(c3.cc === 'ge' && c3.nextPage === 1 && c3.done.join() === 'fr', 'fr finished → next is ge p1');
    const c4 = ckp.countryDone(ckp.countryDone(c3, { cc: 'ge', total: 0, now: T }), { cc: 'de', total: 5, now: T });
    check(c4.cc === null, 'all countries finished → nothing left (cc = null)');

    console.log('— crawlCheckpoint: validation —');
    check(ckp.invalidReason(null) !== null, 'null is invalid');
    check(ckp.invalidReason({ ...c2, v: 99 }) !== null, 'unknown version is invalid');
    check(ckp.invalidReason({ ...c2, runId: '' }) !== null, 'empty runId is invalid');
    check(ckp.invalidReason({ ...c2, nextPage: 0 }) !== null, 'nextPage 0 is invalid');
    check(ckp.invalidReason({ ...c2, cc: 'it' }) !== null, 'current country outside the plan is invalid');
    check(ckp.invalidReason({ ...c2, totals: { fr: -1 } }) !== null, 'negative totals are invalid');
    check(ckp.invalidReason({ ...c2, counters: { queued: 1 } }) !== null, 'incomplete counters are invalid');
    check(ckp.invalidReason({ ...c2, pages: { fr: 0 } }) !== null, 'a bad page of a country is invalid');
    check(ckp.planResume('garbage', { countries: ['fr'], maxPages: 3 }, T).resume === null, 'planResume on garbage: no resume, no throw');

    console.log('— crawlCheckpoint: freshness —');
    const same = { countries: ['fr', 'ge', 'de'], maxPages: 10 };
    const r = ckp.planResume(c2, same, T + 2000 + 60 * 1000);
    check(r.resume && r.resume.countries[0] === 'fr' && r.resume.checkpoint.nextPage === 3, 'fresh checkpoint: resume from fr p3');
    check(r.resume.checkpoint.runId === 'run-1', 'resume keeps the runId (same batchIds → a re-pushed page is a no-op)');
    check(r.resume.countries.join() === 'fr,ge,de' && r.resume.checkpoint.pages.fr === 3 && r.resume.checkpoint.totals.fr === 40, 'resume plan: remaining countries, the page of each, carried totals');
    check(r.resume.checkpoint.counters.queued === 40 && r.changes.length === 0, 'counters carried; no settings change reported');
    check(ckp.planResume(c2, same, c2.progressAt + ckp.MAX_AGE_MS - 1).resume !== null, 'just under 6 h since the last progress: still resumed');
    const old = ckp.planResume(c2, same, c2.progressAt + ckp.MAX_AGE_MS + 1);
    check(old.resume === null && /too old/.test(old.reason), 'over 6 h since the last progress: dropped as too old');
    check(ckp.planResume(c2, same, c2.progressAt - 10 * 60 * 1000).resume === null, 'dated 10 min in the future: dropped');
    check(ckp.planResume(c2, same, c2.progressAt - 30 * 1000).resume !== null, 'a few seconds of clock skew is tolerated');
    check(/finished/.test(ckp.planResume(c4, same, T).reason), 'a finished checkpoint is not resumed');

    console.log('— crawlCheckpoint: crash-loop guard —');
    let loop = c2;
    let n = 0;
    for (;;) {
      const p = ckp.planResume(loop, same, T + 5000);
      if (!p.resume) break;
      loop = p.resume.checkpoint; n += 1;
    }
    check(n === ckp.MAX_RESUMES_WITHOUT_PROGRESS, `resumed ${n}× without progress, then dropped`);
    // What a run saves after it read that page.
    const readOn = (cp, e) => { let saved; ckp.createTracker(cp, (c) => { saved = c; }).take((c) => ckp.pageAccepted(c, e)); return saved; };
    const progressed = readOn(loop, { cc: 'fr', page: 3, total: 60, count: 20, now: T + 6000 });
    check(progressed.resumesWithoutProgress === 0 && ckp.planResume(progressed, same, T + 7000).resume !== null, 'an accepted page resets the crash-loop count');

    console.log('— crawlCheckpoint: retry after a page that never loaded —');
    {
      const m = 60 * 1000;
      const d = [0, 1, 2, 3].map((k) => ckp.retryDelayMs({ ...c2, resumesWithoutProgress: k }));
      check(d[0] === 10 * m && d[1] === 20 * m && d[2] === 40 * m, 'retries after 10, 20, 40 min');
      check(d[3] === null, 'after the 3rd retry without progress: give up');
      // The whole cycle: fail → retry (a resume) → fail …, each resume counted.
      let cp = c2;
      const delays = [];
      for (;;) {
        const delay = ckp.retryDelayMs(cp);
        if (delay == null) break;
        delays.push(delay / m);
        const p = ckp.planResume(cp, same, cp.progressAt + 1000);
        if (!p.resume) break;
        cp = p.resume.checkpoint; // the retry got no further and failed again
      }
      check(delays.join() === '10,20,40' && ckp.retryDelayMs(cp) === null, 'fail/retry cycle: 3 retries (70 min), then dropped');
      const moved = readOn(cp, { cc: 'fr', page: 3, total: 60, count: 20, now: T });
      check(ckp.retryDelayMs(moved) === 10 * m, 'a retry that got a page further starts the backoff over');
    }

    console.log('— crawlCheckpoint: settings changed between runs —');
    const atGe = ckp.pageAccepted(c3, { cc: 'ge', page: 4, total: 70, count: 20, now: T + 4000 }); // fr done, ge → p5
    const a = ckp.planResume(atGe, { countries: ['tr', 'ge', 'fr'], maxPages: 10 }, T + 5000);
    check(a.resume.countries.join() === 'ge,tr' && a.resume.checkpoint.pages.ge === 5, 'added tr, dropped de: continue ge p5, then tr; finished fr not redone');
    check(a.changes.some((c) => /skipped: de/.test(c)) && a.changes.some((c) => /added: tr/.test(c)), 'the change is reported (de skipped, tr added)');
    check(a.resume.checkpoint.totals.fr === 40 && a.resume.checkpoint.totals.ge === 70, 'totals of fr (finished) and ge (current) carried');
    check(a.resume.checkpoint.countries.join() === 'fr,ge,tr' && a.resume.checkpoint.cc === 'ge', 'the rewritten checkpoint holds the new plan');

    const b = ckp.planResume(atGe, { countries: ['fr', 'de'], maxPages: 10 }, T + 5000);
    check(b.resume.countries.join() === 'de' && b.resume.checkpoint.nextPage === 1, 'current country unticked: skip it, go on with de p1');

    const lower = ckp.planResume(atGe, { countries: ['fr', 'ge', 'de'], maxPages: 3 }, T + 5000);
    check(lower.resume.countries.join() === 'de' && lower.resume.checkpoint.done.join() === 'fr,ge', 'maxPages lowered below the current page: ge counts as finished, go on with de');
    const higher = ckp.planResume(atGe, { countries: ['fr', 'ge', 'de'], maxPages: 20 }, T + 5000);
    check(higher.resume.checkpoint.maxPages === 20 && higher.resume.checkpoint.nextPage === 5, 'maxPages raised: same page, deeper limit');

    const nothing = ckp.planResume(atGe, { countries: ['fr'], maxPages: 10 }, T + 5000);
    check(nothing.resume === null && /nothing left/.test(nothing.reason), 'only finished countries left ticked: nothing to resume');

    console.log('— crawlCheckpoint: a country that ended on an error —');
    {
      // fr failed at p3 and was left there; ge was read to its end meanwhile.
      const geDone = ckp.countryDone(ckp.pageAccepted(c2, { cc: 'ge', page: 1, total: 7, count: 7, now: T + 4000 }), { cc: 'ge', total: 7, now: T + 5000 });
      check(geDone.done.join() === 'ge' && geDone.cc === 'fr' && geDone.nextPage === 3, 'it is not finished: the run goes back to its page after the others');
      const back = ckp.planResume(geDone, same, T + 6000);
      check(back.resume.countries.join() === 'fr,de' && back.resume.checkpoint.pages.fr === 3, 'a resume reads the rest of it, and not the finished one');
      const { pages: _none, ...old } = c2; // written by the version before
      check(ckp.invalidReason(old) === null && ckp.planResume(old, same, T + 3000).resume.checkpoint.pages.fr === 3, 'a checkpoint of the previous version still resumes at its page');
    }

    console.log('— crawlCheckpoint: pages that are not acknowledged yet —');
    {
      const saved = [];
      const t = ckp.createTracker(c0, (cp) => saved.push(cp));
      const at = () => { const cp = saved[saved.length - 1]; return cp.cc === null ? 'end' : `${cp.cc}${cp.nextPage}`; };
      const page = (cc, n) => (cp) => ckp.pageAccepted(cp, { cc, page: n, total: n * 20, count: 20, now: T + n });
      t.take(page('fr', 1), { batchId: 'f1' });
      t.take(page('fr', 2), { batchId: 'f2' });
      t.take((cp) => ckp.countryDone(cp, { cc: 'fr', total: 40, now: T }));
      t.take(page('ge', 1), { batchId: 'g1' });
      check(at() === 'fr1' && t.crawled.cc === 'ge' && t.crawled.nextPage === 2, 'the crawl runs ahead, the saved checkpoint stays before the undelivered page');
      t.acknowledged('f2');
      check(at() === 'fr1', 'a later page acknowledged first moves nothing');
      check(t.undelivered.map((p) => p.batchId).join() === 'f1,g1', 'the pages not acknowledged are known');
      const reached = saved[saved.length - 1].reached;
      check(JSON.stringify(reached) === '{"pages":{"fr":3,"ge":2},"done":["fr"]}', 'how far the crawl read is saved all the same');
      const again = [];
      const t2 = ckp.createTracker({ ...saved[saved.length - 1], resumesWithoutProgress: 2 }, (cp) => again.push(cp.resumesWithoutProgress));
      t2.take(page('fr', 1)); t2.take(page('fr', 2)); t2.take((cp) => ckp.countryDone(cp, { cc: 'fr', total: 40, now: T })); t2.take(page('ge', 1));
      const before = again[again.length - 1];
      t2.take(page('ge', 2));
      check(before === 2 && again[again.length - 1] === 0, 'pages done over are no progress, the first new one is');
      check(ckp.invalidReason({ ...c0, reached: { pages: { fr: 'x' }, done: [] } }) === 'bad reached' && ckp.invalidReason({ ...c0, reached: null }) === 'bad reached', 'a malformed one is not trusted');
      t.acknowledged('f1');
      check(at() === 'ge1' && saved[saved.length - 1].done.join() === 'fr', 'the gap closed: past both pages and the finished country');
      t.acknowledged('g1');
      check(at() === 'ge2' && saved[saved.length - 1].counters.queued === 60, 'everything delivered: both agree');
    }

    console.log('— crawlCheckpoint: file —');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ckp-'));
    check(ckp.read(dir).reason === 'none', 'no file → none');
    ckp.write(dir, c2);
    const back = ckp.read(dir);
    check(back.reason === 'ok' && back.cp.nextPage === 3 && !fs.existsSync(path.join(dir, ckp.FILE_NAME + '.tmp')), 'write + read round trip, no temp file left behind');
    fs.writeFileSync(path.join(dir, ckp.FILE_NAME), '{half');
    check(ckp.read(dir).reason === 'unreadable', 'a broken file reads as unreadable, no throw');
    ckp.clear(dir); ckp.clear(dir);
    check(ckp.read(dir).reason === 'none', 'clear removes it (and is safe to repeat)');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log('— scraper.crawl: resume from a page, checkpoint hooks —');
  {
    const { crawl } = require('../scraper');
    // The crawl waits seconds between pages; run every timer at once instead.
    const realSetTimeout = global.setTimeout;
    global.setTimeout = (fn) => setImmediate(fn);
    try {
      const win = fakeWin({ '/next_fr_p1.html': 9, '/next_fr_p2.html': 4, '/next_fr_p3.html': 4, '/next_ge_p1.html': 2 });
      const pages = [];
      const done = [];
      const logs = [];
      const all = await crawl(win, { countries: ['fr', 'ge'], maxPages: 3, startPages: { fr: 2 }, priorTotals: { de: 5, fr: 10 } }, {
        onProgress: (m) => logs.push(m),
        onPage: (events, meta) => { pages.push(`${meta.cc}${meta.page}:${meta.total}`); },
        onCountryDone: (cc, meta) => { done.push(`${cc}:${meta.total}`); },
      });
      check(pages.join() === 'fr2:14,fr3:18,ge1:2', 'each country starts at its page in startPages, others at p1; running totals include the carried ones');
      check(done.join() === 'fr:18,ge:2', 'onCountryDone per finished country (maxPages reached / empty page)');
      check(all.length === 10, 'returns only what this run scraped');
      check(logs.some((m) => m.startsWith('crawl totals: {"de":5,"fr":18,"ge":2} → 25 concerts')), 'totals line covers the whole run, carried countries included');

      console.log('— scraper: how far a country is crawled —');
      const { pageLimit } = require('../scraper');
      check(pageLimit(0) === 500 && pageLimit(100) === 100 && pageLimit(undefined) === 3, 'page limit: 0 = all (with a cap), a number as given, unset = 3');
      const deep = {};
      for (let p = 1; p <= 130; p++) deep[`/next_de_p${p}.html`] = 25;
      const run = async (script, maxPages) => {
        const r = { done: [], logs: [], failures: 0, perCc: {} }; // perCc: last page pushed
        await crawl(fakeWin(script), { countries: ['de', 'tr'], maxPages }, {
          loadRetryDelaysMs: [1],
          onProgress: (m) => r.logs.push(m),
          onPage: (_e, meta) => { r.perCc[meta.cc] = meta.page; },
          onCountryDone: (cc, meta) => { r.done.push(`${cc}:${meta.error ? 'error' : 'ok'}`); },
          onLoadFailure: () => { r.failures += 1; },
        });
        return r;
      };
      const full = await run({ ...deep, '/next_tr_p1.html': 3 }, 0);
      check(full.perCc.de === 130 && full.done.join() === 'de:ok,tr:ok', '0 crawls past page 100 to the first empty page');
      check(!full.logs.some((m) => m.includes('page limit')), 'no limit warning when the listing ended by itself');
      const capped = await run({ ...deep, '/next_tr_p1.html': 3 }, 100);
      check(capped.perCc.de === 100 && capped.logs.some((m) => m.includes('de: stopped at the page limit (100)')), 'a limit that cuts a country off is logged');
      const outage = await run({ ...deep, '/next_de_p120.html': 'http503', '/next_tr_p1.html': 3 }, 0);
      check(outage.perCc.de === 119 && outage.failures === 1 && outage.done.length === 0, 'a deep page that does not load stops the crawl for a later retry, like any other');

      let stop = false;
      const done2 = [];
      await crawl(win, { countries: ['fr', 'ge'], maxPages: 3 }, {
        shouldAbort: () => stop,
        onPage: () => { stop = true; },
        onCountryDone: (cc) => { done2.push(cc); },
      });
      check(done2.length === 0, 'a stop part-way through a country does not mark it finished');

      console.log('— scraper: a page that did not load is not the end of pagination —');
      const { loadFailure, getPage } = require('../scraper');
      const u = 'https://en.concerts-metal.com/next_fr_p2.html';
      check(/-106/.test(loadFailure({ failure: 'ERR_INTERNET_DISCONNECTED (-106)' }, { url: u, count: 0 })), 'navigation failed → load failure');
      check(!!loadFailure({}, { url: 'chrome-error://chromewebdata/', count: 0 }), "Chromium's error page → load failure");
      check(loadFailure({ status: 503 }, { url: u, count: 0 }) === 'HTTP 503' && !!loadFailure({ status: 429 }, { url: u, count: 0 }), 'HTTP 5xx / 429 with no events → load failure');
      check(loadFailure({ status: 404 }, { url: u, count: 0 }) === null && loadFailure({ status: 200 }, { url: u, count: 0 }) === null, '200 or 404 with no events → a real empty listing (end of pagination)');
      check(loadFailure({ status: 503 }, { url: u, count: 0, isChallenge: true }) === null, 'a human check (even with a 503) is left to the check handling');
      check(loadFailure({ failure: 'x (-106)', status: 503, timedOut: true }, { url: u, count: 7 }) === null, 'a page with concerts on it is used, whatever the transport said');
      check(!!loadFailure({ timedOut: true }, { url: u, count: 0 }), 'no events and the load never finished → load failure');

      const fast = { loadRetryDelaysMs: [1, 1, 1] };
      const retryLogs = [];
      const w1 = fakeWin({ '/next_fr_p2.html': ['net', 'http503', 5] });
      const r1 = await getPage(w1, u, { ...fast, onProgress: (m) => retryLogs.push(m) });
      check(r1.count === 5 && !r1.error && w1.loads['/next_fr_p2.html'] === 3, 'fails twice, loads on the 3rd try → its events, no error');
      check(retryLogs.filter((m) => /didn't load .* retry \d\/3/.test(m)).length === 2, 'each retry is logged with the reason');

      const w2 = fakeWin({ '/next_fr_p2.html': 'net' });
      const r2 = await getPage(w2, u, fast);
      check(r2.loadFailed === true && /didn't load after 4 tries/.test(r2.error) && w2.loads['/next_fr_p2.html'] === 4, 'still failing after 3 retries → loadFailed, after 4 loads in all');
      check(r2.count === 0 && r2.events.length === 0, '…with no events');

      const r3 = await getPage(fakeWin({ '/next_fr_p2.html': ['timeout', 4] }), u, fast);
      check(r3.count === 4, 'a load that hung is retried, not read as an empty page');
      const r4 = await getPage(fakeWin({ '/next_fr_p2.html': 'aborted' }), u, fast);
      check(!r4.error && r4.count === 0, 'ERR_ABORTED (a replaced navigation) is not a failure');

      const check3 = { '/next_fr_p1.html': 5, '/next_fr_p2.html': 'check', '/next_ge_p1.html': 3 };
      const r6 = await getPage(fakeWin(check3), u, { ...fast, waitForContinue: async () => 'timeout' });
      check(r6.loadFailed === true, 'a check nobody passed in time is a page that did not load, not an empty one');
      const r7 = await getPage(fakeWin(check3), u, fast);
      check(r7.loadFailed === true, '…also without anyone to ask (headless)');

      let abortNow = false;
      const r5 = await getPage(fakeWin({ '/next_fr_p2.html': 'net' }), u, {
        loadRetryDelaysMs: [10000], shouldAbort: () => abortNow,
        onProgress: (m) => { if (/retry/.test(m)) abortNow = true; },
      });
      check(!r5.loadFailed && /stopped/.test(r5.error), 'a stop during the retry delay ends the wait at once');

      console.log('— scraper.crawl: a page that never loads stops the crawl —');
      const w3 = fakeWin({ '/next_fr_p1.html': 5, '/next_fr_p2.html': 'http503', '/next_ge_p1.html': 3 });
      const pg = [];
      const dn = [];
      const lf = [];
      const tl = [];
      await crawl(w3, { countries: ['fr', 'ge'], maxPages: 5 }, {
        ...fast,
        onProgress: (m) => tl.push(m),
        onPage: (_e, meta) => { pg.push(`${meta.cc}${meta.page}`); },
        onCountryDone: (cc) => { dn.push(cc); },
        onLoadFailure: (f) => { lf.push(`${f.cc} p${f.page}: ${f.reason}`); },
      });
      check(lf.join() === 'fr p2: HTTP 503', 'onLoadFailure names the page and the reason');
      check(dn.length === 0, 'the country it failed in is NOT reported finished');
      check(pg.join() === 'fr1' && !w3.loads['/next_ge_p1.html'], 'the crawl stops there: no more pages, no next country');
      check(tl.some((m) => m.startsWith('crawl totals:')), 'still logs its totals');

      const w4 = fakeWin({ '/next_fr_p1.html': 5, '/next_fr_p2.html': 'http404', '/next_ge_p1.html': 3 });
      const dn4 = [];
      await crawl(w4, { countries: ['fr', 'ge'], maxPages: 5 }, { ...fast, onCountryDone: (cc) => { dn4.push(cc); } });
      check(dn4.join() === 'fr,ge', 'a 404 past the last page still ends the country normally');
    } finally {
      global.setTimeout = realSetTimeout;
    }
  }


  console.log('— metrics —');
  {
    const m = agentMetrics.createMetrics(() => 1700000000000);
    let txt = m.render();
    check(txt.includes('# TYPE agent_crawl_runs_total counter') && txt.includes('# HELP agent_awaiting_verification '), 'render has HELP/TYPE lines');
    check(txt.includes('agent_crawl_runs_total{result="complete"} 0') && txt.includes('agent_pages_pushed_total 0'), 'fresh: zero counters present');
    check(!txt.includes('agent_last_complete_crawl_timestamp_seconds '), 'no complete crawl yet: timestamp omitted');
    m.verificationStarted();
    check(m.render().includes('agent_awaiting_verification 1'), 'verification pause: gauge 1');
    m.verificationEnded('timeout');
    m.verificationStarted(); m.verificationEnded('manual');
    txt = m.render();
    check(txt.includes('agent_awaiting_verification 0') && txt.includes('agent_verification_timeouts_total 1'), 'only a timeout counts; gauge back to 0');
    m.crawlStarted();
    check(m.render().includes('agent_crawl_running 1'), 'crawl running: gauge 1');
    m.pagePushed(); m.pagePushed(); m.pagePushFailed();
    m.outbox(3, 1699990000500); m.schedule(2, new Date(1700003600000));
    txt = m.render();
    check(txt.includes('agent_outbox_pages 3') && txt.includes('agent_outbox_oldest_timestamp_seconds 1699990000'), 'outbox: how many pages wait, and since when');
    check(txt.includes('agent_schedule_failures 2') && txt.includes('agent_next_run_timestamp_seconds 1700003600'), 'schedule: failures in a row and the next run');
    m.outbox(0, null); m.schedule(0, null);
    txt = m.render();
    check(txt.includes('agent_outbox_pages 0') && txt.includes('agent_schedule_failures 0')
      && !txt.includes('agent_outbox_oldest_timestamp_seconds') && !txt.includes('agent_next_run_timestamp_seconds'), 'nothing waits, no schedule: no timestamps');
    m.crawlEnded('partial'); m.crawlEnded('complete'); m.crawlEnded('failed'); m.crawlEnded(null);
    txt = m.render();
    check(txt.includes('agent_crawl_running 0') && txt.includes('agent_crawl_runs_total{result="partial"} 1')
      && txt.includes('agent_crawl_runs_total{result="failed"} 1'), 'run results counted, null ignored');
    check(txt.includes('agent_last_complete_crawl_timestamp_seconds 1700000000'), 'complete run stamps the timestamp');
    check(txt.includes('agent_pages_pushed_total 2') && txt.includes('agent_page_push_failures_total 1'), 'page counters');

    check(agentMetrics.resolvePort(undefined) === 9464 && agentMetrics.resolvePort('off') === null
      && agentMetrics.resolvePort('0') === null && agentMetrics.resolvePort('9999') === 9999 && agentMetrics.resolvePort('x') === 9464, 'resolvePort');
    check(agentMetrics.authOk(undefined, '') && agentMetrics.authOk('Bearer t', 't') && !agentMetrics.authOk('Bearer x', 't') && !agentMetrics.authOk(undefined, 't'), 'authOk');

    check(agentMetrics.isLoopback('127.0.0.1') && agentMetrics.isLoopback('localhost') && !agentMetrics.isLoopback('0.0.0.0') && !agentMetrics.isLoopback('127.metrics.example'), 'isLoopback (IP literals only)');
    check(agentMetrics.startServer({ metrics: m, port: 0, host: '0.0.0.0' }) === null, 'non-loopback host without a token: refuses to start');
    const get = async (srv, headers) => {
      const r = await fetch(`http://127.0.0.1:${srv.address().port}/metrics`, { headers });
      return { status: r.status, type: r.headers.get('content-type'), body: await r.text() };
    };
    const listening = (srv) => new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
    const open = agentMetrics.startServer({ metrics: m, port: 0, host: '127.0.0.1' });
    const locked = agentMetrics.startServer({ metrics: m, port: 0, host: '127.0.0.1', token: 'secret' });
    await Promise.all([listening(open), listening(locked)]);
    try {
      const r = await get(open);
      check(r.status === 200 && /^text\/plain; version=0\.0\.4/.test(r.type) && r.body.includes('agent_pages_pushed_total 2'), 'GET /metrics serves the text format');
      check((await get(locked)).status === 401, 'token set, none sent: 401');
      check((await get(locked, { Authorization: 'Bearer nope' })).status === 401, 'wrong token: 401');
      check((await get(locked, { Authorization: 'Bearer secret' })).status === 200, 'right token: 200');
    } finally {
      for (const srv of [open, locked]) { srv.closeAllConnections(); srv.close(); }
    }
  }

  console.log(`\nTotal: ${passed + failed}, Passed: ${passed}, Failed: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
