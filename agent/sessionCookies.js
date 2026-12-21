/*
 * Keep the site's session cookies across an agent restart.
 *
 * concerts-metal.com remembers "this visitor passed the human check" in its PHP
 * session, and the browser only knows that session through PHPSESSID, a session
 * cookie (no expiry). Chromium keeps session cookies in memory and never writes
 * them to the profile, so every restart (a rollout, a node reboot) starts a new
 * session and the check comes back, although the profile on disk is intact.
 *
 * A desktop browser set to "continue where you left off" saves session cookies
 * on exit and restores them on start. This module does the same, for this one
 * site: save() writes them to a file in the profile directory, restore() puts
 * them back into the cookie store as session cookies again (still no expiry).
 * Whether the session is still valid is the site's call: if it expired on the
 * server, the restored cookie is simply ignored and the check is shown.
 *
 * The file holds live session credentials, so it is written with mode 0600.
 * The cookie store is passed in (Electron's session.cookies), so this file has
 * no Electron dependency and is unit-tested with a fake store.
 */
const fs = require('fs');
const path = require('path');

const SITE = 'concerts-metal.com';
const FILE_NAME = 'session-cookies.json';
// A saved session older than this is not restored. How long the site keeps a
// session is its own setting (it outlived a couple of hours in a desktop
// browser), and restoring a session the server has forgotten is harmless: the
// check simply shows. So the cap is generous; it only stops a months-old file
// from being replayed.
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function belongsTo(domain, site) {
  const d = String(domain || '').replace(/^\./, '').toLowerCase();
  return d === site || d.endsWith(`.${site}`);
}

// Session cookies (no expiry) of `site` and its subdomains.
function pickSessionCookies(cookies, site = SITE) {
  return (cookies || []).filter((c) => c && c.session && c.name && belongsTo(c.domain, site));
}

// Electron's cookies.set() wants a URL plus attributes. A host-only cookie
// (set without a Domain attribute, like PHPSESSID here) must be set WITHOUT
// `domain`, or it would turn into a domain cookie sent to every subdomain.
// No expirationDate: it stays a session cookie, exactly as the site made it.
function toSetDetails(c) {
  const host = String(c.domain).replace(/^\./, '');
  const cookiePath = c.path || '/';
  const details = {
    url: `${c.secure ? 'https' : 'http'}://${host}${cookiePath}`,
    name: c.name,
    value: c.value,
    path: cookiePath,
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  if (!c.hostOnly) details.domain = c.domain;
  if (c.sameSite && c.sameSite !== 'unspecified') details.sameSite = c.sameSite;
  return details;
}

// Parse the saved file; returns the cookies to restore and why (for the log).
function parseSaved(text, now, maxAgeMs = MAX_AGE_MS) {
  let data;
  try { data = JSON.parse(text); } catch { return { cookies: [], reason: 'unreadable' }; }
  if (!data || !Array.isArray(data.cookies) || typeof data.savedAt !== 'number') {
    return { cookies: [], reason: 'unreadable' };
  }
  const ageMs = now - data.savedAt;
  if (ageMs < 0 || ageMs > maxAgeMs) return { cookies: [], ageMs, reason: 'too old' };
  return { cookies: pickSessionCookies(data.cookies), ageMs, reason: 'ok' };
}

// Write atomically: a crash mid-write must not leave a half file behind.
function writeFilePrivate(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

async function save(store, dir, now = Date.now()) {
  const cookies = pickSessionCookies(await store.get({}));
  writeFilePrivate(path.join(dir, FILE_NAME), JSON.stringify({ savedAt: now, cookies }));
  return cookies.map((c) => c.name);
}

async function restore(store, dir, now = Date.now()) {
  const file = path.join(dir, FILE_NAME);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { names: [], reason: 'none saved' }; }
  const { cookies, ageMs, reason } = parseSaved(text, now);
  const names = [];
  for (const c of cookies) {
    await store.set(toSetDetails(c));
    names.push(c.name);
  }
  return { names, ageMs, reason };
}

module.exports = {
  SITE, FILE_NAME, MAX_AGE_MS, pickSessionCookies, toSetDetails, parseSaved, save, restore,
};
