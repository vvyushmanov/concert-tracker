/** The numbers of the concert search (#348, lib/concertSearch/numbers.ts). Pure: npx tsx tests/search-numbers.test.ts */
import type { PageSeen } from '@/lib/concertSearch/check';
import { bySite, byVersion, compare, numbersOf, type AnswerRow, type ArtistShares, type ClaimRow } from '@/lib/concertSearch/numbers';

let passed = 0;
let failed = 0;
const same = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n     got  ${g}\n     want ${w}`);
};
const DAY = 86400;
let id = 0;
const claim = (day: number, city: string, more: Partial<ClaimRow> = {}): ClaimRow =>
  ({ id: ++id, day: day * DAY, city, country: 'de', venue: null, verdict: 'confirmed', why: null, pages: [], fate: null, dry: false, concertId: null, judged: null, ...more });
const answer = (artistId: number, askedAt: number, claims: ClaimRow[], more: Partial<AnswerRow> = {}): AnswerRow =>
  ({ id: ++id, artistId, name: `Band ${artistId}`, model: 'm', question: 4, check: 1, state: 'CHECKED', failure: null, askedAt: askedAt * DAY, atOnce: false, seconds: 20, price: 25_000, guessed: false, known: 0, knownNamed: 0, knownSeen: 0, claims, ...more });

console.log('— the way of a concert —');
const some = numbersOf([
  answer(1, 0, [
    claim(10, 'Berlin', { fate: 'joined', concertId: 7 }), claim(11, 'Ulm', { fate: 'new', concertId: 8 }), claim(12, 'Bonn', { fate: 'rejected' }), claim(13, 'Kiel'),
    claim(14, 'Jena', { verdict: 'not there', why: 'day' }), claim(15, 'Hof', { verdict: 'not there', why: 'day' }), claim(16, 'Gera', { verdict: 'unopened', why: 'HTTP 403' }), claim(17, 'Suhl', { verdict: 'held back', why: 'postponed' }),
  ], { known: 4, knownNamed: 3, knownSeen: 2, seconds: 60 }),
  answer(2, 0, [claim(11, 'Ulm', { fate: 'joined', concertId: 8 })], { known: 1, knownNamed: 1, knownSeen: 1, seconds: 10 }),
  answer(3, 0, [], { state: 'FAILED', failure: 'timeout', guessed: true, price: 80_000 }),
]);
same([some.asked, some.answered, some.failed, some.spent, some.guessed, some.seconds], [3, 2, [['timeout', 1]], 0.13, 1, 60], 'questions, and what they cost: also the one without an answer');
same([some.named, some.worthALook, some.opened, some.confirmed], [9, 8, 7, 5], 'named, worth a look, a page opened, seen on it');
same([some.added, some.joined, some.again, some.rejected, some.waiting, some.dry], [1, 2, 0, 1, 1, false], 'what became of them');
same(some.lost, [{ at: 'not there', why: 'day', count: 2 }, { at: 'held back', why: 'postponed', count: 1 }, { at: 'unopened', why: 'HTTP 403', count: 1 }], 'where the others were lost, the most first');
same([some.known, some.knownNamed, some.knownConfirmed], [5, 4, 3], 'against what the crawl knew');
same(numbersOf([]).asked + numbersOf([]).confirmed, 0, 'no questions: zeros');

const dry = numbersOf([
  answer(1, 0, [claim(20, 'Ulm', { fate: 'new', dry: true, venue: 'Zelt' })]), answer(2, 0, [claim(20, 'ulm', { fate: 'new', dry: true, venue: 'ZELT' }), claim(20, 'Bonn', { fate: 'new', dry: true })]),
  answer(1, 7, [claim(20, 'Ulm', { fate: 'new', dry: true, judged: 'wrong' }), claim(21, 'Ulm', { judged: 'right' })]),
]);
same([dry.added, dry.dry, dry.judged], [2, true, { right: 1, wrong: 1 }], 'one evening that three answers name would have become one concert');
const on = (url: string, has = true) => ({ pages: [{ site: 'club.example', url, opened: true, days: true, has }] });
const night = (...bands: Partial<ClaimRow>[]) => numbersOf(bands.map((more, i) => answer(i + 1, 0, [claim(20, 'Berlin', { fate: 'new', dry: true, ...more })]))).added;
same([night({}, {}), night({ venue: 'TBA' }, { venue: 'TBA' }), night({ venue: 'Hole' }, { venue: 'Zelt' })], [2, 2, 2], 'two bands in one city are two concerts');
same([night(on('/a'), on('/a')), night(on('/a', false), on('/a', false)), night({ venue: 'Hole' }, on('/a'), { venue: 'hole', ...on('/a') })], [1, 2, 1], 'but one in the same house, or on the same page');
const gone = numbersOf(['Vale', 'Mire'].map((name) => answer(0, 0, [claim(20, 'Berlin', { fate: 'new', dry: true, judged: 'wrong' })], { artistId: null, name })));
same([gone.added, gone.judged.wrong], [2, 2], 'artists that are gone from the app are told apart by their names');

console.log('— the same artist again —');
const twice = [
  answer(1, 0, [claim(5, 'Ulm'), claim(20, 'Bonn'), claim(21, 'Kiel'), claim(22, 'Hof', { verdict: 'not there' })]), answer(1, 7, [claim(20, 'Bonn (NRW)', { verdict: 'unopened' })]), answer(1, 8, [], { state: 'FAILED' }),
  answer(2, 3, [claim(20, 'Jena')]),
];
same(numbersOf(twice).steady, { had: 2, again: 1 }, 'of what was seen on a page and is still to come, one is named again');
same(numbersOf(twice.toReversed()).steady, { had: 2, again: 1 }, 'in whatever order they come');

console.log('— versions and sites —');
same(byVersion([answer(1, 0, []), answer(1, 1, [], { question: 5 }), answer(2, 2, [], { question: 5 }), answer(3, 3, [], { check: 2 })]).map((v) => [v.question, v.check, v.asked, v.since / DAY]), [[4, 2, 1, 3], [5, 1, 2, 1], [4, 1, 1, 0]], 'each version by itself, the newest first');
const page = (site: string, path: string, more: Partial<PageSeen> = {}): PageSeen => ({ site, url: `https://${site}/${path}`, opened: true, days: true, has: false, ...more });
const sites = bySite([
  answer(1, 0, [claim(1, 'Ulm', { pages: [page('a.example', 'tour', { has: true }), page('b.example', 'x', { opened: false, days: false, why: 'HTTP 403' })] }), claim(2, 'Bonn', { pages: [page('a.example', 'tour')] })]),
  answer(2, 0, [claim(1, 'Ulm', { pages: [page('b.example', 'x', { days: false }), page('b.example', 'y', { opened: false, days: false, why: 'HTTP 403' })] })]),
]);
same(sites, [
  { site: 'b.example', pages: 3, opened: 1, readable: 0, had: 0, why: [['HTTP 403', 2], ['no days', 1]] },
  { site: 'a.example', pages: 1, opened: 1, readable: 1, had: 1, why: [] },
], 'a page counts once in an answer, and has what one of its concerts was found on');

console.log('— is one version better? —');
const artists = (...all: [known: number, before: number, after: number][]): ArtistShares[] => all.map(([known, before, after]) => ({ known, before, after }));
same(compare(artists([0, 0, 0])), null, 'nobody knows a concert of theirs: no answer');
const better = compare(Array.from({ length: 20 }, (_, i) => ({ known: 10, before: 5, after: i % 4 === 0 ? 6 : 7 })))!;
same([better.artists, better.before, better.after, better.from > 0.1, better.to < 0.21], [20, 0.5, 0.675, true, true], 'better with nearly everybody: that is no chance');
const chance = compare(artists([40, 10, 30], [10, 8, 4], [10, 7, 4], [10, 9, 5], [10, 6, 5]))!;
same([chance.difference > 0, chance.from < 0, chance.to > 0], [true, true, true], 'better with one long tour alone: that may be');
same(compare(artists([40, 10, 30], [10, 8, 4])), compare(artists([40, 10, 30], [10, 8, 4])), 'the same rows, the same range');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
