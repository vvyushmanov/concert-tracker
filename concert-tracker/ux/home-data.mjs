// Dump the concerts the home page renders for the logged-in user, exactly as
// the server passed them to <ConcertGrid initialConcerts=…>, read from the
// page's React Server Components payload. Useful for prototypes and stats.
//
//   npm run ux:data        # -> <UX_OUT>/home-concerts.json
import fs from 'node:fs';
import path from 'node:path';
import { BASE, OUT, launchLoggedIn } from './lib.mjs';

const { browser, statePath } = await launchLoggedIn();
const ctx = await browser.newContext({ storageState: statePath });
const page = await ctx.newPage();
await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
const raw = await page.evaluate(() => (self.__next_f || []).map((x) => x[1] || '').join(''));
await browser.close();

// Find the JSON array after "initialConcerts": by bracket matching (strings skipped).
const at = raw.indexOf('"initialConcerts":');
if (at < 0) throw new Error('initialConcerts not found in the RSC payload (empty list, or the prop was renamed)');
const start = raw.indexOf('[', at);
let depth = 0;
let i = start;
for (; i < raw.length; i++) {
  const ch = raw[i];
  if (ch === '"') {
    for (i++; raw[i] !== '"'; i++) if (raw[i] === '\\') i++;
  } else if (ch === '[') depth++;
  else if (ch === ']' && --depth === 0) break;
}
// Long strings (e.g. a festival's performers JSON) are sent as separate text
// rows ("12:T<hex byte length>,<text>", not always after a newline) and
// referenced as "$12": inline them.
const buf = Buffer.from(raw, 'utf8');
function textRow(id) {
  const m = new RegExp(`(?<![0-9a-zA-Z])${id}:T([0-9a-f]+),`).exec(raw);
  if (!m) return null;
  const from = Buffer.byteLength(raw.slice(0, m.index + m[0].length), 'utf8');
  return buf.subarray(from, from + parseInt(m[1], 16)).toString('utf8');
}
const resolve = (v) => {
  if (typeof v === 'string' && /^\$[0-9a-f]+$/.test(v)) return textRow(v.slice(1)) ?? v;
  if (Array.isArray(v)) return v.map(resolve);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
  return v;
};
const concerts = resolve(JSON.parse(raw.slice(start, i + 1)));
const file = path.join(OUT, 'home-concerts.json');
fs.writeFileSync(file, JSON.stringify(concerts, null, 2));
console.log(`${concerts.length} concerts -> ${file}`);
