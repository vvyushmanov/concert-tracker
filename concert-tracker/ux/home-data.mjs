// Dump the concerts the home page renders for the logged-in user, exactly as
// the server passed them to <ConcertGrid initialConcerts=…>, read from the
// page's React Server Components (Flight) payload. Useful for prototypes and stats.
//
//   npm run ux:data        # -> <UX_OUT>/home-concerts.json
import fs from 'node:fs';
import path from 'node:path';
import { BASE, OUT, launchLoggedIn } from './lib.mjs';

// Fetch the complete HTML instead of reading self.__next_f in the page: once
// Next.js hydrates it replaces __next_f.push, so later chunks never land there.
const { browser, state } = await launchLoggedIn();
const ctx = await browser.newContext({ storageState: state });
const resp = await ctx.request.get(`${BASE}/`);
if (!resp.ok()) throw new Error(`GET ${BASE}/ -> ${resp.status()}`);
const html = await resp.text();
await browser.close();

// <script>self.__next_f.push([1,"<JSON-escaped chunk>"])</script>; type 1 = Flight text.
const raw = [...html.matchAll(/self\.__next_f\.push\((\[.*?\])\)<\/script>/gs)]
  .map((m) => JSON.parse(m[1]))
  .filter((x) => x[0] === 1)
  .map((x) => x[1])
  .join('');

// Find the JSON array after "initialConcerts": by bracket matching (strings skipped).
const at = raw.indexOf('"initialConcerts":');
if (at < 0) throw new Error('initialConcerts not found in the RSC payload (empty list, or the prop was renamed)');
const start = raw.indexOf('[', at);
let depth = 0;
let i = start;
for (; i < raw.length; i++) {
  const ch = raw[i];
  if (ch === '"') {
    for (i++; i < raw.length && raw[i] !== '"'; i++) if (raw[i] === '\\') i++;
  } else if (ch === '[') depth++;
  else if (ch === ']' && --depth === 0) break;
}
if (depth !== 0) throw new Error('initialConcerts array is truncated in the payload');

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

// Flight string encodings that occur here:
//   "$$x"        a string that starts with "$"
//   "$undefined" undefined
//   "$D<iso>"    a Date
//   "$<hex>"     a text row (above)
//   "$<hex>:a:b" a path to an object sent earlier (concert.artist is the same
//                object as concert.artists[0].artist); resolved after decoding.
const pathRefs = [];
const decode = (v, holder, key) => {
  if (typeof v === 'string' && v[0] === '$') {
    if (v[1] === '$') return v.slice(1);
    if (v === '$undefined') return undefined;
    if (v[1] === 'D') return v.slice(2);
    if (/^\$[0-9a-f]+$/.test(v)) return textRow(v.slice(1)) ?? v;
    if (/^\$[0-9a-f]+:/.test(v)) pathRefs.push({ holder, key, ref: v });
    return v;
  }
  if (Array.isArray(v)) {
    v.forEach((x, k) => { v[k] = decode(x, v, k); });
    return v;
  }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) v[k] = decode(v[k], v, k);
    return v;
  }
  return v;
};
const concerts = decode(JSON.parse(raw.slice(start, i + 1)));

// A path is relative to its row's root; the ones here all point inside initialConcerts.
for (const { holder, key, ref } of pathRefs) {
  const parts = ref.split(':');
  const from = parts.indexOf('initialConcerts');
  if (from < 0) throw new Error(`unsupported Flight reference ${ref}`);
  const target = parts.slice(from + 1).reduce((o, k) => o?.[k], concerts);
  if (target === undefined || typeof target === 'string') throw new Error(`dangling Flight reference ${ref}`);
  holder[key] = target;
}

const file = path.join(OUT, 'home-concerts.json');
fs.writeFileSync(file, JSON.stringify(concerts, null, 2));
console.log(`${concerts.length} concerts -> ${file}`);
