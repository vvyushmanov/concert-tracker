/**
 * Which listings are one show (lib/sameShow.ts). The Python writer has the same rules, and
 * scripts/tests/test_same_show.py runs the same cases:
 *   npx tsx tests/same-show.test.ts
 */
import { findShow, fold, knowsBetter, lineupOf, noVenue, partOf, samePlace, sameShow, showOf, sourceIdFromUrl } from '@/lib/sameShow';
import cases from './same-show-cases.json';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, msg: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
};

interface Said { start: number; end: number; city: number; venue: string; performers: string[]; number?: number; listings?: number[]; listed?: number }
const show = (s: Said) => showOf({
  start: s.start, end: s.end, cityId: s.city, venue: s.venue, performers: JSON.stringify(s.performers),
  sourceId: s.number === undefined ? null : `cm:${s.number}`, listings: s.listings?.map((n) => `cm:${n}`), listedAt: s.listed,
});

console.log('\n== names, venues, addresses, lineups ==');
for (const [text, want] of cases.folds) eq(fold(text), want, `"${text}" is "${want}"`);
for (const [venue, none] of cases.venues as [string | null, boolean][]) eq(noVenue(venue), none, `${JSON.stringify(venue)}: ${none ? 'no place' : 'a place'}`);
for (const [url, id] of cases.sourceIds) eq(sourceIdFromUrl(url), id, `${JSON.stringify(url)}: ${id}`);
for (const [json, want] of cases.lineups as [string | null, string[]][]) eq(lineupOf(json), want, `lineup of ${JSON.stringify(json)}`);

console.log('\n== two listings ==');
for (const c of cases.cases) {
  const [a, b] = [show(c.a), show(c.b)];
  eq([sameShow(a, b), sameShow(b, a)], [c.same, c.same], `${c.name}: ${c.same ? 'one show' : 'two'}`);
  eq([knowsBetter(a, b), knowsBetter(b, a)], c.better, '    which of them the concert says');
  if (c.place !== undefined) eq([samePlace(a, b), samePlace(b, a)], [c.place, c.place], '    the same place');
  if (c.part !== undefined) eq([partOf(a, b), partOf(b, a)], c.part, '    a part of the other');
}

console.log('\n== one listing among the stored shows ==');
for (const c of cases.find) eq(findShow(show(c.listing), c.stored.map(show)), c.index, c.name);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
