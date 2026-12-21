/*
 * Unit tests for the agent's PURE-LOGIC modules — no Electron required.
 *   node test/agent-units.test.js
 *
 * Covers scheduler.nextRunAt (cadence math), scraper.buildPageUrl (URL shape),
 * and ingestClient pushBatch/postConcerts guard clauses. The full crawl +
 * Turnstile + per-page push cycle is the manual Electron checkpoint; the HTTP
 * path against the live route is covered separately (ingest-client-live).
 */
const assert = require('assert');
const vm = require('vm');
const { nextRunAt } = require('../scheduler');
const { buildPageUrl, isListingUrl } = require('../scraper');
const { pushBatch, postConcerts } = require('../ingestClient');
const {
  isLoginUrl, isLimitUrl, loginUrlFor, isLoggedInProfileUrl, isSignedInLanding,
  buildLoginPageProbeScript, buildLoginAutofillScript,
} = require('../loginAutofill');
const { resolveCountry, countryName, allCountries, normalizeCountryState } = require('../countries');
const sessionCookies = require('../sessionCookies');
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

  console.log('\n— ingestClient.pushBatch guards (fail fast, before any retry) —');
  await throwsWith(() => pushBatch([], {}), 'ingestUrl not configured', 'missing url throws');
  await throwsWith(() => pushBatch([], { url: 'http://x' }), 'ingestToken not configured', 'missing token throws');
  await throwsWith(() => pushBatch('nope', { url: 'http://x', token: 't' }), 'must be an array', 'non-array payload throws');

  console.log('\n— loginAutofill.isLoginUrl / isLimitUrl —');
  check(isLoginUrl('https://en.concerts-metal.com/login.html'), 'matches the en sign-in page');
  check(isLoginUrl('https://www.concerts-metal.com/login.html'), 'matches any host');
  check(!isLoginUrl('https://en.concerts-metal.com/next_fr_p1.html'), 'rejects a listing page');
  check(!isLoginUrl('https://en.concerts-metal.com/login.html.foo'), 'rejects a non-login path that contains login.html');
  check(!isLoginUrl('not a url'), 'rejects a non-URL string');
  check(isLimitUrl('https://en.concerts-metal.com/limit.html'), 'isLimitUrl matches the limit page');
  check(!isLimitUrl('https://en.concerts-metal.com/login.html'), 'isLimitUrl rejects the login page');

  console.log('\n— loginAutofill.loginUrlFor (preserves origin) —');
  check(loginUrlFor('https://en.concerts-metal.com/limit.html') === 'https://en.concerts-metal.com/login.html', 'en limit → en login');
  check(loginUrlFor('https://www.concerts-metal.com/limit.html') === 'https://www.concerts-metal.com/login.html', 'www limit → www login (same host)');
  check(loginUrlFor('garbage') === 'https://en.concerts-metal.com/login.html', 'falls back to en host on a bad URL');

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
  // The no-creds branch returns before touching the DOM, so it runs in a bare sandbox.
  check(
    vm.runInNewContext(buildLoginAutofillScript('', '')) === 'no-creds',
    'returns "no-creds" when both fields are empty'
  );
  check(
    vm.runInNewContext(buildLoginAutofillScript('', '', true)) === 'no-creds',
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

  console.log(`\nTotal: ${passed + failed}, Passed: ${passed}, Failed: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
