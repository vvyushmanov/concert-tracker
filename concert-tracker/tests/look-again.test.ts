/**
 * Integration test for lib/lookAgain.ts (#349): what a search has found is looked for again on its pages once a week.
 * What counts as gone, what as moved, and what says nothing. The pages are made up, nothing is opened. Needs a test
 * database (tools/test-db.sh):
 *   npx tsx tests/look-again.test.ts
 */
import './require-test-db';
import type { Prisma } from '@prisma/client';
import { updateDelisted } from '@/lib/delisted';
import { normalizeCity } from '@/lib/ingest/city';
import { writePage } from '@/lib/ingest/page';
import { lookAtFound } from '@/lib/lookAgain';
import type { Opened } from '@/lib/pageCheck/openPage';
import { prisma } from '@/lib/prisma';

const P = '__test_look_';
const DAY = 86400;
const START = Date.UTC(2027, 0, 4, 9) / 1000;
let passed = 0;
let failed = 0;
const same = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n     got  ${g}\n     want ${w}`);
};

let now = START;
const key = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
const shown = (day: string) => `${day.slice(8)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
type Show = [day: string, city: string, venue?: string, more?: string];
/** What each address gives: a tour page with these shows, one of its own (<…>), or why it doesn't open. */
const site = new Map<string, Show[] | string>();
const opened: string[] = [];
let onOpen: (() => Promise<unknown>) | undefined;
const open = async (url: string): Promise<Opened> => {
  opened.push(url);
  await onOpen?.();
  const has = site.get(url);
  if (has?.[0] === '<') return { kind: 'page', url, on: key(now), html: has as string };
  if (has === undefined || typeof has === 'string') return { kind: 'unopened', why: has ?? 'HTTP 404', again: has?.startsWith('HTTP 5') ?? false };
  const band = P + new URL(url).hostname.split('.')[0];
  return { kind: 'page', url, on: key(now), html: `<html><head><title>${band} – Official Website</title></head><body><h1>${band} on tour</h1>
    ${has.map(([day, city, venue = 'Hall', more = '']) => `<div class="row"><span>${shown(day)}</span> <span>${P}${city}</span> <span>${venue}</span> <span>${more}</span></div>`).join('\n')}</body></html>` };
};

const tourOf = (band: string) => `https://${band.toLowerCase()}.example/tour`;
/** What a search has found of a band, as its page says it. The page is there from then on. */
async function find(band: string, shows: Show[], more: object = {}) {
  site.set(tourOf(band), shows);
  const { rejected } = await writePage(shows.map(([day, city, venue = 'Hall']) => ({
    artist: P + band.toLowerCase(), event_url: tourOf(band), date_start: day, date_end: null, venue, city: P + city, country: 'Germany', performers: [], ...more,
  })), { observedAt: now, tag: '[t]' });
  if (rejected.length) throw new Error(rejected.map((r) => r.reason).join());
}
async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const real = { log: console.log, warn: console.warn, error: console.error };
  for (const level of ['log', 'warn', 'error'] as const) console[level] = () => {};
  try { return await work(); } finally { Object.assign(console, real); }
}
/** So many days later, both jobs. → What the look saw, in short. */
async function later(days: number) {
  now += days * DAY;
  opened.length = 0;
  const report = await quietly(async () => {
    const r = await lookAtFound(now, '[t]', undefined, open);
    await updateDelisted(now);
    return r;
  });
  if (report.failed.length) throw new Error(report.failed.join());
  return report.looked.map(({ row, finding }) => [row.sourceId.slice(-10), finding.kind]).sort().map((x) => x.join(' ')).join(', ');
}
const ours = { eventUrl: { contains: '.example/' }, artists: { some: { artist: { name: { startsWith: P } } } } } satisfies Prisma.ConcertWhereInput;
/** Every concert: its day, city, and what is said of it. */
const all = async () => (await prisma.concert.findMany({ where: ours, orderBy: [{ dateStart: 'asc' }, { id: 'asc' }], include: { cityMapping: true, sources: { orderBy: { sourceId: 'asc' } } } }))
  .map((c) => `${key(c.dateStart).slice(5)} ${c.cityMapping.originalCity.replace(P, '')}${c.delistedAt === null ? '' : ' gone'}${c.sources.map((s) => (s.goneAt !== null ? ' (gone)' : s.missedAt !== null ? ' (missed)' : '')).join('')}`);
const idOf = async (day: string) => (await prisma.concert.findFirstOrThrow({ where: { ...ours, dateStart: Date.parse(`${day}T00:00:00Z`) / 1000 }, orderBy: { id: 'asc' } })).id;

async function wipe() {
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // with its marks
  await prisma.concert.deleteMany({ where: ours });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  site.clear();
  onOpen = undefined;
  now = START;
}
async function cleanup() {
  await wipe();
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: normalizeCity(P) } } });
}
async function section(title: string) {
  await wipe();
  console.log(`— ${title} —`);
}

const [A, B, C, D]: Show[] = [['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg'], ['2027-04-14', 'Dresden'], ['2027-04-16', 'Leipzig']];

async function week() {
  await section('once a week');
  await find('Vale', [A, B]);
  same([await later(3), opened.length], ['', 0], 'not three days after they were found');
  same([await later(4), opened], ['2027-04-10 there, 2027-04-12 there', [tourOf('Vale')]], 'after a week, and the page once for both');
  same(await later(0), '', 'and not again');
  const user = await prisma.user.create({ data: { username: `${P}user`, hashedPassword: 'x', createdAt: now, updatedAt: now } });
  await prisma.userConcert.create({ data: { userId: user.id, concertId: await idOf('2027-04-12'), status: 'GOING', createdAt: now, updatedAt: now } });
  const told = async () => (await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { id: 'asc' } })).map((n) => n.type);

  site.set(tourOf('Vale'), [A]);
  same([await later(7), await all()], ['2027-04-10 there, 2027-04-12 missing', ['04-10 Berlin', '04-12 Hamburg (missed)']], 'one that the page doesn’t name any more isn’t gone at the first look');
  same([await later(2), await all(), await told()], ['', ['04-10 Berlin', '04-12 Hamburg (missed)'], []], 'nor is it looked for before the next week');
  await later(5);
  same([await all(), await told()], [['04-10 Berlin', '04-12 Hamburg gone (gone)'], ['CONCERT_GONE']], 'at the second it is, and who is going is told');
  await later(7);
  same([await all(), await told()], [['04-10 Berlin', '04-12 Hamburg gone (gone)'], ['CONCERT_GONE']], 'once');
  site.set(tourOf('Vale'), [A, B]);
  await later(7);
  same([await all(), await told()], [['04-10 Berlin', '04-12 Hamburg'], ['CONCERT_GONE', 'CONCERT_BACK']], 'the page names it again: it is back');

  now = Date.parse('2027-04-09T09:00:00Z') / 1000 - 7 * DAY;
  await later(0);
  site.set(tourOf('Vale'), []);
  same(await later(7), '2027-04-12 elsewhere', 'the day before it isn’t looked for: a page may have cleared it away');

  await section('a page that calls them otherwise');
  await find('Vale', [A]);
  const { id: artistId } = await prisma.artist.findFirstOrThrow({ where: { name: `${P}vale` } });
  await prisma.artistSearch.create({ data: { artistId, nextAt: now, names: JSON.stringify([`Вейл ${P}`]) } });
  site.set(tourOf('Vale'), `<html><head><title>Вейл ${P}</title></head><body><h1>Вейл ${P}</h1><p>10.04.2027 ${P}Berlin, Hall</p></body></html>`);
  same(await later(7), '2027-04-10 there', 'has them all the same, if that is a name of theirs');

  await section('two bands of one evening');
  await find('Vale', [A, B]);
  await find('Other', [A, B], { performers: [`${P}vale`] });
  const bill = async () => JSON.parse((await prisma.concert.findUniqueOrThrow({ where: { id: await idOf(B[0]) }, select: { performers: true } })).performers).length;
  same([(await all()).length, await bill()], [2, 2], 'are one concert');
  for (const band of ['Vale', 'Other']) site.set(tourOf(band), [A]);
  await later(7);
  const time = Date.now;
  let ticks = 0;
  Date.now = () => time() + 1000 * ticks++; // each look at the clock is a second later
  try { await later(7); } finally { Date.now = time; }
  same([(await all())[1], await bill()], ['04-12 Hamburg gone (gone) (gone)', 2], 'dropped by both pages in one run: gone, and still of both');
  await section('when it was noticed');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), [A]);
  await later(7);
  onOpen = () => new Promise((done) => { setTimeout(done, 1100); });
  await later(7);
  const { goneAt } = await prisma.concertSource.findFirstOrThrow({ where: { goneAt: { not: null }, concert: ours } });
  same(goneAt! > now, true, 'is when it was written, not when the run began: else the job after it could take it for old');
}

async function crawled() {
  await section('a listing has it, too');
  await find('Vale', [A, B]);
  const listing = { event_url: `https://en.concerts-metal.com/concert_-_${P}x-9700001.html`, event_name: '', date_start: B[0], date_end: B[0], venue: 'Hall', city: P + B[1], country: 'Germany', performers: [`${P}vale`, `${P}other`], ticket_links: [] };
  await writePage([listing], { observedAt: now, tag: '[t]' });
  const both = async () => (await prisma.concertSource.findMany({ where: { concert: { dateStart: Date.parse(`${B[0]}T00:00:00Z`) / 1000, artists: { some: { artist: { name: `${P}vale` } } } }, }, orderBy: { sourceId: 'asc' }, include: { concert: true } }))
    .map((s) => [s.sourceId.split(':')[0], s.goneAt !== null, s.concert.delistedAt !== null]);
  site.set(tourOf('Vale'), [A]);
  for (let i = 0; i < 2; i++) {
    await later(7);
    await writePage([listing], { observedAt: now, tag: '[t]' }); // the next crawl
  }
  same(await both(), [['cm', false, false], ['web', true, false]], 'only the page has dropped it: the concert is on');
  await prisma.concertSource.updateMany({ where: { sourceId: 'cm:9700001' }, data: { goneAt: now - 1 } });
  await quietly(() => updateDelisted(now + 1));
  same(await both(), [['cm', false, false], ['web', true, false]], 'a listing that was seen since then is up');
  await prisma.concertSource.updateMany({ where: { sourceId: 'cm:9700001' }, data: { goneAt: now + 1 } });
  await quietly(() => updateDelisted(now + 1));
  same(await both(), [['cm', true, true], ['web', true, true]], 'both have: it is gone');
  await prisma.concert.deleteMany({ where: { eventUrl: listing.event_url } });
}

async function nothing() {
  await section('what says nothing');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), 'HTTP 503');
  const states = [];
  for (let i = 0; i < 4; i++) { await later(7); states.push(await all()); }
  same(states, Array(4).fill(['04-10 Berlin', '04-12 Hamburg']), 'a page that doesn’t open, however long');
  await section('one of two pages doesn’t open now');
  await find('Vale', [A, B], { pages: ['https://hall.example/shows'] });
  site.set('https://hall.example/shows', 'HTTP 503');
  same(await later(7), '2027-04-10 there, 2027-04-12 there', 'the other one has them');
  site.set(tourOf('Vale'), [A]);
  same([await later(7), await later(7), await later(7)], Array(3).fill('2027-04-10 there, 2027-04-12 elsewhere'), 'the other one has only the first: this one may still have the second');
  same(await all(), ['04-10 Berlin', '04-12 Hamburg (missed)'], 'so it isn’t gone after two weeks');
  await later(7);
  same(await all(), ['04-10 Berlin', '04-12 Hamburg gone (gone)'], 'but not for ever');
  await section('a page that was taken down');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), 'HTTP 404');
  same([await later(7), await later(7)], Array(2).fill('2027-04-10 elsewhere, 2027-04-12 elsewhere'), 'they may be on another one');
  same(await all(), ['04-10 Berlin (missed)', '04-12 Hamburg (missed)'], 'so they aren’t gone after two weeks');
  await later(7);
  same(await all(), ['04-10 Berlin (missed)', '04-12 Hamburg (missed)'], 'nor after three');
  await later(7);
  same(await all(), ['04-10 Berlin gone (gone)', '04-12 Hamburg gone (gone)'], 'but then');
  await section('a whole tour');
  await find('Vale', [A, B, C]);
  site.set(tourOf('Vale'), [D]);
  same([await later(7), await later(7)], Array(2).fill('2027-04-10 elsewhere, 2027-04-12 elsewhere, 2027-04-14 elsewhere'), 'none of three is found: that may be the page');
  same(await all(), ['04-10 Berlin (missed)', '04-12 Hamburg (missed)', '04-14 Dresden (missed)'], 'and they aren’t gone yet');
  await later(7);
  await later(7);
  same(await all(), ['04-10 Berlin gone (gone)', '04-12 Hamburg gone (gone)', '04-14 Dresden gone (gone)'], 'after three weeks they are');
  await section('a search has just found it');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), [A]);
  await later(7);
  onOpen = async () => { onOpen = undefined; now += 60; await find('Vale', [A, B]); now -= 60; site.set(tourOf('Vale'), [A]); };
  await later(7);
  same(await all(), ['04-10 Berlin', '04-12 Hamburg'], 'while its page was opened: that is newer');
}

async function moved() {
  await section('a new day');
  await find('Vale', [A, B]);
  const id = await idOf(B[0]);
  site.set(tourOf('Vale'), [A, ['2027-09-20', 'Hamburg']]);
  same([await later(7), await all()], ['2027-04-10 there, 2027-04-12 missing', ['04-10 Berlin', '04-12 Hamburg (missed)']], 'the first look only notices');
  same([await later(7), await all(), await idOf('2027-09-20')], ['2027-04-10 there, 2027-04-12 moved', ['04-10 Berlin', '09-20 Hamburg'], id], 'the second moves it: the same concert, on its new day');
  same([await later(7), await all()], ['2027-04-10 there, 2027-04-12 there', ['04-10 Berlin', '09-20 Hamburg']], 'where it is found from then on');
  await section('not a second show');
  await find('Vale', [A, B, ['2027-09-20', 'Hamburg']]);
  site.set(tourOf('Vale'), [A, ['2027-09-20', 'Hamburg']]);
  await later(7);
  await later(7);
  same(await all(), ['04-10 Berlin', '04-12 Hamburg gone (gone)', '09-20 Hamburg'], 'that was known before beside this one: this one is off');
  await section('found on its new day by the next search');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), [A, ['2027-09-20', 'Hamburg']]);
  await later(7);
  await find('Vale', [A, ['2027-09-20', 'Hamburg']]);
  same(await later(7), '2027-04-10 there, 2027-04-12 moved, 2027-09-20 there', 'the old one moves there, too (lib/duplicates.ts makes one of them)');
  await section('while another of its pages doesn’t open');
  await find('Vale', [A, B], { pages: ['https://hall.example/shows'] });
  site.set('https://hall.example/shows', 'HTTP 503');
  site.set(tourOf('Vale'), [A, ['2027-09-20', 'Hamburg']]);
  same([await later(7), await later(7), await all()], ['2027-04-10 there, 2027-04-12 elsewhere', '2027-04-10 there, 2027-04-12 moved', ['04-10 Berlin', '09-20 Hamburg']], 'the one that does says where to');
  await section('nobody knows where to');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), [A, ['2027-09-20', 'Hamburg'], ['2027-09-21', 'Hamburg']]);
  await later(7);
  await later(7);
  same(await all(), ['04-10 Berlin', '04-12 Hamburg gone (gone)'], 'two other days in this city');
  await section('another house');
  await find('Vale', [A, [B[0], B[1], 'Uferlos']]);
  site.set(tourOf('Vale'), [A, ['2027-09-20', 'Hamburg', 'Markthalle']]);
  await later(7);
  await later(7);
  same(await all(), ['04-10 Berlin', '04-12 Hamburg gone (gone)'], 'on another day in another house is another show');
  await section('a day on which they play somewhere else');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), `<html><head><title>${P}Vale</title></head><body><h1>${P}Vale 2027</h1><p>April</p><p>10 – ${P}Berlin, Hall</p><p>12 – ${P}Hamburg, Hall</p></body></html>`);
  await later(7);
  same([(await later(7)).includes('moved'), (await all()).filter((c) => c.startsWith('04-10'))], [false, ['04-10 Berlin']], 'is no new day: the page is only read wrongly');
  await section('a hall between two towns');
  await find('Vale', [A, B]);
  const source = { sourceId: { endsWith: ':2027-04-12' }, concert: ours };
  const { said } = await prisma.concertSource.findFirstOrThrow({ where: source });
  site.set(tourOf('Vale'), [A, [B[0], 'Altona']]);
  same(await later(7), '2027-04-10 there, 2027-04-12 missing', 'its pages put it into the next one');
  await prisma.concertSource.updateMany({ where: source, data: { said: JSON.stringify({ ...JSON.parse(said!), city_on_pages: `${P}Altona` }) } });
  same([await later(7), await all()], ['2027-04-10 there, 2027-04-12 there', ['04-10 Berlin', '04-12 Hamburg']], 'and is found there, when that is known (lib/ingest/found.ts)');
  await section('cancelled');
  await find('Vale', [A, B]);
  site.set(tourOf('Vale'), [A, [B[0], B[1], 'Hall', 'CANCELLED']]);
  same([await later(7), await all()], ['2027-04-10 there, 2027-04-12 cancelled', ['04-10 Berlin', '04-12 Hamburg gone (gone)']], 'says the page: gone at once');
}

async function many() {
  await section('too many at once');
  const bands = Array.from({ length: 25 }, (_, i) => `Band${String.fromCharCode(97 + i)}`);
  for (const band of bands) await find(band, [A, B]);
  now += 7 * DAY;
  const first = await quietly(() => lookAtFound(now, '[t]', undefined, open));
  const second = await quietly(() => lookAtFound(now, '[t]', undefined, open));
  same([[first.artists, first.left], [second.artists, second.left]], [[20, 5], [5, 0]], 'a run looks for so many artists, the next one for the others');
  const gone = () => prisma.concertSource.count({ where: { goneAt: { not: null }, concert: ours } });
  for (const band of bands) site.set(tourOf(band), [A]);
  const run = async (days: number) => {
    now += days * DAY;
    const all = [];
    for (let i = 0; i < 2; i++) all.push(await quietly(() => lookAtFound(now, '[t]', undefined, open)));
    return all.reduce((n, r) => n + r.held, 0);
  };
  same([await run(7), await gone()], [0, 0], 'each band loses one show');
  same([await run(7), await gone()], [20, 5], 'of 20 bands at once: they wait. Of 5: gone');
  same([await run(7), await gone()], [20, 5], 'and wait');
  same([await run(7), await gone()], [0, 25], 'but not for ever');
}

async function main() {
  await cleanup();
  await week();
  await crawled();
  await nothing();
  await moved();
  await many();
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
