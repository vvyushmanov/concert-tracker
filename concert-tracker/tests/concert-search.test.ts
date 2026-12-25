/**
 * Integration test for the concert search (#344, lib/concertSearch/job.ts): what it may spend, whom it asks, what becomes of
 * an answer that is only counted and of one that is stored, and that nothing paid for is lost or asked twice. The engine
 * and the pages are made up, nothing is opened or paid. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/concert-search.test.ts
 */
import './require-test-db';
import type { Prisma } from '@prisma/client';
import { drainLoop } from '@/app/api/ingest/worker';
import { book, monthStart, spentSince } from '@/lib/concertSearch/budget';
import type { Answer, Bill, Engine, Failure } from '@/lib/concertSearch/engine';
import { followedArtists, searchDaily, searchNow } from '@/lib/concertSearch/job';
import { judge } from '@/lib/concertSearch/judge';
import { allNumbers, judgedLately, lastAnswers, toLookAt } from '@/lib/concertSearch/numbersData';
import type { Named, Question } from '@/lib/concertSearch/question';
import { SEARCH_KEYS } from '@/lib/concertSearch/settings';
import { parseDayKey } from '@/lib/concertDates';
import { getRelevantConcerts } from '@/lib/concerts';
import { SEARCH_BATCH } from '@/lib/crawlCoverage';
import { normalizeCity } from '@/lib/ingest/city';
import { writePage } from '@/lib/ingest/page';
import { lookAtFound } from '@/lib/lookAgain';
import { getNews } from '@/lib/news';
import type { Opened } from '@/lib/pageCheck/openPage';
import { prisma } from '@/lib/prisma';
import { standingOf } from '@/lib/standing';
import { FakeProvider } from './fake-provider';

process.env.INGEST_WORKER_ENABLED = 'false'; // the queue is drained here, when the test says so
const P = '__test_search_';
const DAY = 86400;
const START = Date.UTC(2027, 0, 4, 9) / 1000;
let passed = 0;
let failed = 0;
const same = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n     got  ${g}\n     want ${w}`);
};
const day = (key: string) => parseDayKey(key)!;
const short = (s: string) => s.replaceAll(P, '');

// -- the world ----------------------------------------------------------------------

const musicbrainz = new FakeProvider();
const at = () => musicbrainz.now / 1000;
const later = (days: number) => { musicbrainz.now += days * DAY * 1000; };

type Show = [day: string, city: string, more?: Partial<Named>];
const tour = (band: string) => `https://${band.toLowerCase()}.example/tour`;
const FULL: Bill = { price: 24_000, guessed: false, inputTokens: 90_000, cacheWrites: 0, cacheReads: 0, outputTokens: 900, searches: 1, fetches: 1 };
const PRICE = 80_000;

class FakeEngine implements Engine {
  name = 'fake';
  model = 'made-up';
  highestPrice = PRICE;
  asked: { artist: string; question: Question; leftOut: string[] }[] = [];
  /** What it says of each; nothing: no concerts. */
  says = new Map<string, Show[] | Failure | (() => Promise<never>)>();
  atOnce = 0;
  most = 0;
  /** So many have to be under way before it answers: a slow machine may start the next one late. */
  together = 1;
  async ask(question: Question, { leftOut }: { leftOut: string[] }): Promise<Answer> {
    const artist = short(question.artist);
    this.asked.push({ artist, question, leftOut });
    this.most = Math.max(this.most, ++this.atOnce);
    const giveUp = performance.now() + 10_000;
    do await new Promise((r) => setTimeout(r, 50)); while (this.most < this.together && performance.now() < giveUp);
    this.atOnce--;
    const says = this.says.get(artist) ?? [];
    if (typeof says === 'function') return says();
    if (typeof says === 'string') return { kind: 'failed', failure: says, detail: 'made up', bill: { ...FULL, price: says === 'key' || says === 'busy' ? 0 : FULL.price } };
    return { kind: 'answered', text: `{"about":"${artist}"}`, bill: FULL, named: says.map(([key, city, more]) => ({
      day: day(key), city: P + city, country: 'de', venue: 'Hall', with: [], urls: [tour(artist)], evidence: key, status: 'on', byOthers: false, ...more }) as Named) };
  }
}
let engine = new FakeEngine();
/** What each page has; nothing: it isn't there. */
const site = new Map<string, Show[] | string>();
const open = async (url: string): Promise<Opened> => {
  const has = site.get(url);
  if (has === undefined || typeof has === 'string') return { kind: 'unopened', why: has ?? 'HTTP 404', again: has?.startsWith('HTTP 5') ?? false };
  const band = P + new URL(url).hostname.split('.')[0];
  return { kind: 'page', url, on: new Date(musicbrainz.now).toISOString().slice(0, 10), html: `<html><head><title>${band} – Official Website</title></head><body><h1>${band} on tour</h1>
    ${has.map(([d, city, more]) => `<div class="row"><span>${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}</span> <span>${P}${city}</span> <span>Hall</span>${(more?.with ?? []).map((who) => ` <span>${who}</span>`).join('')}</div>`).join('\n')}</body></html>` };
};
/** An answer whose pages have all of it. */
function plays(band: string, ...shows: Show[]) {
  engine.says.set(band, shows);
  site.set(tour(band), shows);
}

const mode = (value: string, more: Record<string, string> = {}) => Promise.all(Object.entries({ CONCERT_SEARCH: value, ...more }).map(([key, v]) =>
  prisma.setting.upsert({ where: { key }, update: { value: v }, create: { key, value: v, valueType: 'string', createdAt: 0, updatedAt: 0 } })));
async function user(name: string, bands: string[], since = START - 100 * DAY) {
  const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: since, updatedAt: since } });
  for (const band of bands) {
    const artist = await prisma.artist.upsert({ where: { name: P + band }, update: {}, create: { name: P + band, createdAt: since, updatedAt: since } });
    await prisma.userArtist.create({ data: { userId: id, artistId: artist.id, createdAt: since, updatedAt: since } });
  }
  return id;
}
async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const real = { log: console.log, warn: console.warn, error: console.error };
  for (const level of ['log', 'warn', 'error'] as const) console[level] = () => {};
  try { return await work(); } finally { Object.assign(console, real); }
}
const search = (options: Parameters<typeof searchNow>[1] = {}) => quietly(() => searchNow({ engine, tag: '[t]', open }, { mayStore: true, ...options }));
const drain = () => quietly(drainLoop);
/** The crawl's page of a show. */
const crawl = (number: number, band: string, key: string, city: string, more: object = {}) => quietly(() => writePage([{
  event_url: `https://en.concerts-metal.com/concert_-_${P}x-${9_700_000 + number}.html`, event_name: `${P}${band}`, date_start: key, date_end: key, venue: 'TBD', city: P + city, country: 'Germany',
  performers: [P + band], ticket_links: [], ...more,
}], { observedAt: at(), tag: '[t]' }));

const ours = { artists: { some: { artist: { name: { startsWith: P } } } } } satisfies Prisma.ConcertWhereInput;
const concerts = async () => (await prisma.concert.findMany({ where: ours, orderBy: [{ dateStart: 'asc' }, { id: 'asc' }], include: { cityMapping: true, sources: { orderBy: { sourceId: 'asc' } } } }))
  .map((c) => `${new Date(c.dateStart * 1000).toISOString().slice(5, 10)} ${short(c.cityMapping.originalCity)} ${c.venue}: ${c.sources.map((s) => s.sourceId.split(':')[0]).join(' ')}`);
const claims = async () => (await prisma.searchClaim.findMany({ orderBy: { id: 'asc' }, include: { answer: true } }))
  .map((c) => `${short(c.answer.name)} ${short(c.city)}: ${c.verdict}${c.why ? ` (${c.why})` : ''}${c.fate ? `, ${c.fate}${c.dry ? ' (dry)' : ''}` : ''}${c.changed ? ` +${c.changed}` : ''}`);
const answers = () => prisma.searchAnswer.findMany({ orderBy: { id: 'asc' } });

async function wipe() {
  await prisma.searchAnswer.deleteMany({});
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: SEARCH_BATCH } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.concert.deleteMany({ where: ours });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.setting.deleteMany({ where: { key: { in: SEARCH_KEYS.filter((k) => k !== 'CONCERT_SEARCH') } } });
  await prisma.jobRun.deleteMany({ where: { job: 'search' } });
  site.clear();
  engine = new FakeEngine();
  musicbrainz.now = START * 1000;
  musicbrainz.answers({ status: 404, json: {} });
}
async function section(title: string, how = 'keep') {
  await wipe();
  await mode(how);
  console.log(`— ${title} —`);
}

// -- the tests ----------------------------------------------------------------------

async function money() {
  same((await prisma.setting.findUnique({ where: { key: 'CONCERT_SEARCH' } }))?.value, 'off', 'the seed has put the switch there, and off');
  await section('what it may spend', 'off');
  await user('fan', ['Vale', 'Mire', 'Rust']);
  const off = await search();
  same([off.asked, engine.asked.length, off.stopped?.why], [0, 0, 'off'], 'off: nobody is asked');
  same([await quietly(searchDaily), await prisma.jobRun.count({ where: { job: 'search' } })], [null, 0], 'and there is no run, either');
  await mode('keep');
  same([await quietly(searchDaily), await prisma.jobRun.count({ where: { job: 'search' } })], [null, 0], 'nor without a key');

  const write = (tx: Prisma.TransactionClient) => tx.searchAnswer.create({ data: { name: P, engine: 'e', model: 'm', question: 1, check: 1, why: 'round', beyond: '', crawled: false, leftOut: 0, askedAt: START, price: PRICE } }).then(() => 'asked');
  await mode('keep', { CONCERT_SEARCH_MONTH_USD: '0.2' });
  same((await Promise.all([1, 2, 3, 4].map(() => book(PRICE, START, write)))).sort(), ['asked', 'asked', 'the month is used up', 'the month is used up'], 'four at the same moment, and money for two: two are asked');
  same([await spentSince(monthStart(START)), await spentSince(START + 1)], [2 * PRICE, 0], 'which is what the month has cost');
  same(await book(PRICE, START + 31 * DAY, write), 'asked', 'the next month begins with nothing');
  await prisma.searchAnswer.deleteMany({});
  await mode('keep', { CONCERT_SEARCH_MONTH_USD: '20', CONCERT_SEARCH_PER_DAY: '1' });
  same([await book(PRICE, START, write), await book(PRICE, START, write), await book(PRICE, START + DAY, write)], ['asked', 'the day is used up', 'asked'], 'and so many questions a day');

  await section('the money runs out');
  await mode('keep', { CONCERT_SEARCH_MONTH_USD: '0.17' });
  await user('fan', ['Vale', 'Mire', 'Rust', 'Sleet', 'Tarn', 'Umber']);
  const report = await search();
  const cost = await spentSince(0);
  same([report.stopped?.why, cost <= 170_000, report.asked + report.left, engine.asked.length], ['the month is used up', true, 6, report.asked], 'it stops, and the others wait');
  same(await prisma.artistSearch.count({ where: { askedAt: null, nextAt: 0 } }) > 0, true, 'whoever wasn’t asked is still due');
}

async function counted() {
  await section('only counted');
  await user('fan', ['Vale', 'Mire']);
  await crawl(1, 'Vale', '2027-04-10', 'Berlin');
  await crawl(2, 'Vale', '2027-04-20', 'Ulm');
  plays('Vale', ['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg'], ['2027-04-14', 'Dresden', { status: 'cancelled' }], ['2027-04-16', 'Leipzig', { byOthers: true }]);
  site.set(tour('Vale'), [['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg']]);
  (engine.says.get('Vale') as Show[]).push(['2027-04-18', 'Bonn']);
  const before = await concerts();
  const report = await search();
  same([report.asked, report.answered, report.tried, report.handed, report.failed], [2, 2, 2, 0, []], 'both are asked, and two concerts are tried');
  same(await claims(), ['Vale Berlin: confirmed, joined (dry) +venue', 'Vale Hamburg: confirmed, new (dry)', 'Vale Dresden: held back (cancelled)', 'Vale Leipzig: held back (by others)', 'Vale Bonn: not there (day)'], 'what each would have become');
  same([await concerts(), await prisma.concertSource.count({ where: { sourceId: { startsWith: 'web:' } } })], [before, 0], 'and nothing is stored');
  const [vale] = (await answers()).filter((a) => a.name === `${P}Vale`);
  same([vale.state, vale.price, vale.guessed, vale.known, vale.knownNamed, vale.knownSeen, (vale.missed ?? '').split(',').length, vale.crawled], ['CHECKED', FULL.price, false, 2, 1, 1, 1, true], 'the answer: what it cost, and that it lacks one of the crawl’s two');
  same(await prisma.searchClaim.count({ where: { OR: [{ storedAt: { not: null } }, { batchId: { not: null } }] } }), 0, 'no claim passes for a stored one');

  engine.asked = [];
  same([(await search()).asked, engine.asked.length], [0, 0], 'the same day nobody is asked again');
  later(7);
  await search();
  same(engine.asked.map((a) => a.artist), ['Vale'], 'after a week the one with concerts, the other after four');
}

async function stored() {
  await section('stored');
  const fan = await user('fan', ['Vale']);
  await crawl(1, 'Vale', '2027-04-10', 'Berlin');
  plays('Vale', ['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg']);
  await search();
  later(1);
  await mode('store');
  same([(await search({ mayStore: false })).handed, await prisma.ingestBatch.count({ where: { batchId: { startsWith: SEARCH_BATCH } } })], [0, 0], 'not where the worker is off: nobody would take it');
  const seenAt = (await prisma.searchClaim.findFirstOrThrow()).seenAt;
  const report = await search();
  const [batch] = await prisma.ingestBatch.findMany({ where: { batchId: { startsWith: SEARCH_BATCH } } });
  same([report.asked, report.handed, batch.status, batch.received, batch.observedAt], [0, 2, 'PENDING', 2, seenAt], 'what was only counted before is handed on, as of the day it was seen');
  same((await claims()), ['Vale Berlin: confirmed', 'Vale Hamburg: confirmed'], 'and what storing would have done is forgotten');
  same((await search()).handed, 0, 'once');
  await drain();
  same(await concerts(), ['04-10 Berlin Hall: cm web', '04-12 Hamburg Hall: web'], 'one concert knows its venue now, the other is new');
  same(await claims(), ['Vale Berlin: confirmed, joined +venue', 'Vale Hamburg: confirmed, new'], 'and each claim says so');
  const rows = await prisma.searchClaim.findMany({ orderBy: { id: 'asc' }, select: { concertId: true, sourceId: true, storedAt: true, dry: true } });
  same(rows.map((r) => [r.concertId !== null, r.sourceId?.slice(0, 4), r.storedAt !== null, r.dry]), [[true, 'web:', true, false], [true, 'web:', true, false]], 'with its concert, its source, and when');

  console.log('— who hears of it —');
  // The writer has the clock of the computer, this test one of its own
  await prisma.searchClaim.updateMany({ where: { storedAt: { not: null } }, data: { storedAt: at() } });
  const since = async (key: string) => (await prisma.artistConcert.findFirstOrThrow({ where: { artist: { name: `${P}Vale` }, concert: { dateStart: day(key) } } })).tellSince;
  same((await since('2027-04-12'))! <= at(), true, 'the first answer: whoever followed them by then');
  later(7);
  const lastAsked = (await answers()).at(-1)!.askedAt;
  plays('Vale', ['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg'], ['2027-04-20', 'Ulm']);
  await search();
  await drain();
  same(await concerts(), ['04-10 Berlin Hall: cm web', '04-12 Hamburg Hall: web', '04-20 Ulm Hall: web'], 'the next answer adds one');
  same([await since('2027-04-20'), (await claims()).slice(2)], [lastAsked + 8 * DAY, ['Vale Berlin: confirmed, again', 'Vale Hamburg: confirmed, again', 'Vale Ulm: confirmed, new']], 'for who follows them since the answer that hadn’t got it, or before');
  same(await prisma.userArtist.count({ where: { userId: fan } }), 1, 'and nobody’s list has changed');
  // Somebody new follows artists nobody was asked about yet: their tour may be months old. The two are on it together
  const early = await user('early', ['Mire', 'Rust']);
  const late = await user('late', ['Mire', 'Rust'], at() - 3600);
  // and one of them has it on their page only a week later
  plays('Mire', ['2027-05-01', 'Kiel', { with: [`${P}Rust`] }]);
  await search();
  await drain();
  same((await concerts()).slice(-1), ['05-01 Kiel Hall: web'], 'one answer has it, and says who else plays');
  await prisma.concert.updateMany({ where: ours, data: { createdAt: at() } });
  await prisma.artistConcert.updateMany({ where: { concertId: { in: (await prisma.concert.findMany({ where: ours })).map((c) => c.id) } }, data: { createdAt: at() } });
  const news = async (id: number) => (await getNews(id, (await getRelevantConcerts(id)).concerts, START)).size;
  same([await news(early), await news(late)], [1, 0], 'the first answer about somebody: news to who waited when the search began to store, not to who has just come');
}

async function wrong() {
  await section('what goes wrong');
  await user('fan', ['Vale', 'Mire', 'Rust', 'Sleet', 'Tarn', 'Umber', 'Wane', 'Yarrow']);
  for (const band of ['Vale', 'Mire', 'Rust', 'Sleet', 'Tarn', 'Umber', 'Wane', 'Yarrow']) engine.says.set(band, 'busy');
  const busy = await search();
  same([busy.stopped, busy.asked <= 5], [{ why: '3 questions in a row failed', isWrong: true }, true], 'three in a row: it stops, but for those it had begun');
  same(await prisma.artistSearch.count({ where: { failures: { gt: 0 } } }), 0, 'busy says nothing about the artist');
  engine.asked = [];
  engine.says.clear();
  engine.together = 3;
  same([(await search()).asked, engine.most], [8, 3], 'so all of them are asked in the next run, three at a time');

  await section('an answer that can’t be read');
  await user('fan', ['Vale']);
  engine.says.set('Vale', 'broken');
  await search();
  same((await answers()).map((a) => [a.state, a.failure, a.price]), [['FAILED', 'broken', FULL.price]], 'is paid for');
  same([(await search()).asked, (later(1), await search()).asked], [0, 1], 'and asked for again the next day, not the same');

  await section('the key is refused');
  await user('fan', ['Vale', 'Mire', 'Rust', 'Sleet', 'Tarn']);
  for (const band of ['Vale', 'Mire', 'Rust', 'Sleet', 'Tarn']) engine.says.set(band, 'key');
  same([(await search()).stopped?.why, engine.asked.length <= 3], ['the key was refused', true], 'nobody else is asked');

  await section('the server stops');
  await user('fan', ['Vale']);
  plays('Vale', ['2027-04-12', 'Hamburg']);
  engine.says.set('Vale', () => Promise.reject(new Error('gone')));
  await search();
  same((await answers()).map((a) => [a.state, a.price]), [['ASKED', PRICE]], 'in the middle of a question: it counts with its highest price');
  musicbrainz.now += 16 * 60_000;
  await search();
  same([(await answers()).map((a) => [a.state, a.failure, a.price]), (await prisma.artistSearch.findFirstOrThrow({ where: { askedAt: { not: null } } })).failures], [[['FAILED', 'interrupted', PRICE]], 1], 'a quarter of an hour later nobody waits for it any more');
  later(1);
  plays('Vale', ['2027-04-12', 'Hamburg']);
  site.delete(tour('Vale'));
  await search();
  await prisma.searchAnswer.updateMany({ where: { state: 'CHECKED' }, data: { state: 'ANSWERED' } });
  await prisma.searchClaim.updateMany({ data: { verdict: null } });
  site.set(tour('Vale'), [['2027-04-12', 'Hamburg']]);
  engine.asked = [];
  const report = await search();
  same([engine.asked.length, report.tried, await claims()], [0, 1, ['Vale Hamburg: confirmed, new (dry)']], 'an answer that wasn’t checked yet is checked by the next run, and nobody is asked');

  await section('a page that is down');
  await user('fan', ['Vale']);
  plays('Vale', ['2027-04-12', 'Hamburg']);
  site.set(tour('Vale'), 'HTTP 503');
  await search();
  const first = await claims();
  site.set(tour('Vale'), [['2027-04-12', 'Hamburg']]);
  await search();
  same(await claims(), first, 'isn’t opened again at once: a few runs by hand would use up its tries');
  later(1);
  await search();
  same([first, await claims(), engine.asked.length], [['Vale Hamburg: unopened (HTTP 503)'], ['Vale Hamburg: confirmed, new (dry)'], 1], 'but the next day, without a question');
  site.set(tour('Vale'), 'HTTP 503');
  await prisma.searchClaim.updateMany({ data: { verdict: 'unopened', again: true, fate: null, tries: 1 } });
  for (let i = 0; i < 4; i++) {
    later(1);
    await search();
  }
  same((await prisma.searchClaim.findFirstOrThrow()).tries, 3, 'three times in all');
}

async function asking() {
  await section('what is asked');
  const jp = await prisma.country.upsert({ where: { code: 'jp' }, update: {}, create: { code: 'jp', name: 'Japan', createdAt: 0, updatedAt: 0 } });
  const fan = await user('fan', ['Vale', 'Mire']);
  await prisma.userActiveCountry.create({ data: { userId: fan, countryId: jp.id, createdAt: START } });
  await prisma.artist.update({ where: { name: `${P}Vale` }, data: { mbid: '11111111-2222-4333-8444-555555555555' } });
  musicbrainz.answers({ json: { disambiguation: 'US doom band', genres: [], area: null, relations: [
    { type: 'official homepage', ended: true, url: { resource: 'https://old.example/' } }, { type: 'official homepage', ended: false, url: { resource: 'https://www.facebook.com/vale' } },
    { type: 'official homepage', ended: false, url: { resource: 'https://vale.example/' } }, { type: 'youtube', ended: false, url: { resource: 'https://youtube.example/' } }] } });
  await search();
  const of = (band: string) => engine.asked.find((a) => a.artist === band)!;
  same([of('Vale').question.about, of('Vale').question.site, of('Vale').question.beyond, of('Mire').question.site ?? null], ['US doom band', 'https://vale.example/', ['jp'], null], 'which one of that name, their own site, and the countries far away');
  same([of('Vale').leftOut.includes('songkick.com'), (await answers()).map((a) => a.beyond)], [true, ['jp', 'jp']], 'and no closed site');
  const before = musicbrainz.asked.length;
  later(29);
  await search();
  same([engine.asked.length > 2, musicbrainz.asked.length], [true, before], 'MusicBrainz isn’t asked again for 90 days');
  await prisma.artistSearch.updateMany({ where: { artist: { name: { startsWith: P } } }, data: { lookedUpAt: null } });
  await prisma.providerCooldown.create({ data: { provider: 'musicbrainz', nextAttemptAt: at() + 40 * DAY, reason: 'made up', updatedAt: at() } });
  later(29);
  engine.asked = [];
  await search();
  same([engine.asked.length > 0, of('Vale').question.site, musicbrainz.asked.length], [true, 'https://vale.example/', before], 'nor while it is paused: what is known of the artist has to do');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'musicbrainz' } });
  const many = ['Rust', 'Sleet', 'Tarn', 'Umber', 'Wane', 'Yarrow', 'Zinc', 'Birch'];
  await user('another', many);
  for (const [i, band] of many.entries()) await prisma.artist.update({ where: { name: P + band }, data: { mbid: `11111111-2222-4333-8444-66666666666${i}` } });
  musicbrainz.answers('unreachable');
  engine.asked = [];
  await search();
  const tried = new Set(musicbrainz.asked.map((a) => a.url.pathname)).size; // three at a time, so up to two more are on their way
  same([many.every((band) => engine.asked.some((a) => a.artist === band)), await prisma.providerCooldown.count({ where: { provider: 'musicbrainz' } }), tried >= 3 && tried <= 5], [true, 1, true], 'three failures begin such a pause, and everybody is asked about all the same');
  await prisma.providerCooldown.deleteMany({ where: { provider: 'musicbrainz' } });
  musicbrainz.answers({ status: 404, json: {} });
  const far = Array.from({ length: 45 }, (_, i) => `z${i + 10}`);
  await prisma.country.createMany({ data: far.map((code) => ({ code, name: `${P}${code}`, createdAt: 0, updatedAt: 0 })), skipDuplicates: true });
  const all = await prisma.country.findMany({ where: { code: { in: far } } });
  await prisma.userActiveCountry.createMany({ data: all.map((c) => ({ userId: fan, countryId: c.id, createdAt: START })) });
  later(29);
  engine.asked = [];
  await search();
  same([of('Vale').question.beyond.length, (later(7), await search()).asked], [40, 0], 'more countries than fit into a question don’t make anybody due again');
  if (jp.createdAt === 0) await prisma.country.delete({ where: { id: jp.id } }).catch(() => {});

  await section('old answers');
  await user('fan', ['Vale']);
  plays('Vale', ['2027-08-12', 'Hamburg']);
  await search();
  later(91);
  await mode('keep', { CONCERT_SEARCH_PER_DAY: '0' });
  await search();
  same([(await answers()).map((a) => a.text), (await prisma.searchClaim.findMany()).map((c) => c.evidence)], [[null], [null]], 'lose the words of other people after 90 days, and keep the numbers');
}

async function judged() {
  await section('an admin looks at it', 'store');
  await user('fan', ['Vale', 'Mire']);
  plays('Vale', ['2027-04-10', 'Berlin'], ['2027-04-12', 'Hamburg']);
  plays('Mire', ['2027-04-12', 'Hamburg']);
  await crawl(1, 'Vale', '2027-04-10', 'Berlin');
  await search();
  await drain();
  const gone = async () => (await prisma.concertSource.findMany({ where: { sourceId: { startsWith: 'web:' }, concert: { dateStart: day('2027-04-12') } } })).map((s) => [s.goneAt !== null, s.wrongAt !== null]);
  const listed = (await toLookAt(at(), 10)).map((c) => `${short(c.artist)} ${short(c.city)} ${c.pages.filter((p) => p.has).length}`);
  same([await concerts(), listed.length, listed[0].endsWith(' Hamburg 1')], [['04-10 Berlin Hall: cm web', '04-12 Hamburg Hall: web web'], 1, true], 'what only the search knows is to be looked at, once, though two artists have it');
  const vale = (await prisma.searchClaim.findFirstOrThrow({ where: { day: day('2027-04-12'), answer: { name: `${P}Vale` } } })).id;
  same([await judge(vale, 'right', null, at()), await gone(), (await prisma.searchClaim.findUniqueOrThrow({ where: { id: vale } })).judged], [{ isStored: false }, [[false, false], [false, false]], 'right'], 'right: nothing changes');
  const looking = async () => (await toLookAt(at(), 10)).map((c) => `${short(c.artist)} ${short(c.city)}`);
  const lately = async () => (await judgedLately(at(), 10)).map((c) => `${short(c.artist)} ${short(c.city)}: ${c.judged} ${c.judgedWhy}`);
  same([await judge(vale, 'wrong', 'a cover band', at()), await gone()], [{ isStored: true }, [[true, true], [false, false]]], 'wrong: it is gone from what was found for this artist, and stands by the page of the other');
  same([await looking(), await lately()], [['Mire Hamburg'], ['Vale Hamburg: wrong a cover band']], 'which has to be looked at next, and what was said can be found again');
  const mire = (await prisma.searchClaim.findFirstOrThrow({ where: { day: day('2027-04-12'), answer: { name: `${P}Mire` } } })).id;
  same([await judge(mire, 'wrong', null, at()), await gone()], [{ isStored: true }, [[true, true], [true, true]]], 'wrong as well: nothing is left of it');
  same(await looking(), [], 'and nobody has to look at it again');
  same((await followedArtists(at())).map((a) => a.lostAt), [null, null], 'nor is it a concert that has vanished: nobody is asked where it is');
  later(7);
  await search();
  await drain();
  same([(await claims()).slice(-3).sort(), await gone(), (await concerts()).length], [['Mire Hamburg: held back (judged wrong)', 'Vale Berlin: confirmed, again', 'Vale Hamburg: held back (judged wrong)'], [[true, true], [true, true]], 2], 'the next answers name it, their pages have it, and it stays gone');
  const looked = await quietly(() => lookAtFound(at() + 7 * DAY, '[t]', undefined, open));
  same([looked.looked.length, await gone()], [1, [[true, true], [true, true]]], 'the weekly look doesn’t bring it back, either');
  const standing = async () => standingOf(await prisma.concertSource.findMany({ where: { sourceId: { startsWith: 'web:' }, concert: { dateStart: day('2027-04-12') } } }), at());
  later(20);
  same([await judge(vale, null, null, at()), await gone(), await standing()], [{ isStored: true }, [[false, false], [true, true]], 'on'], 'taken back weeks later: it is there again');
  await judge(vale, 'wrong', null, at());
  await prisma.concertSource.updateMany({ where: { wrongAt: { not: null } }, data: { goneAt: at() - 30 * DAY } });
  same([await judge(vale, null, null, at()), await gone()], [{ isStored: true }, [[true, false], [true, true]]], 'but one that its page had dropped before stays gone');
  same([await judge(2_000_000_000, 'wrong', null, at()), await judge((await prisma.searchClaim.findFirstOrThrow({ where: { verdict: 'held back' } })).id, 'wrong', null, at())], [null, null], 'one that isn’t there, or was never seen on a page, can’t be judged');

  await section('taken back by a later answer', 'store');
  await user('fan', ['Vale']);
  plays('Vale', ['2027-04-12', 'Hamburg']);
  await search();
  await drain();
  await mode('keep');
  later(7);
  await search();
  const [older, newer] = await prisma.searchClaim.findMany({ orderBy: { id: 'asc' } });
  same([older.dry, newer.dry, await judge(older.id, 'wrong', null, at()), await gone()], [false, true, { isStored: true }, [[true, true]]], 'one is stored, and the next only counted');
  same([(await judgedLately(at(), 10)).map((c) => c.id), await judge(newer.id, null, null, at()), await gone()], [[newer.id], { isStored: true }, [[false, false]]], 'the list has the newer, and undoing that brings back the stored one');
  same([await judge(newer.id, 'wrong', null, at()), await gone()], [{ isStored: true }, [[true, true]]], 'as it is wrong by either');

  await section('one that has moved since', 'store');
  await user('fan', ['Vale']);
  plays('Vale', ['2027-04-12', 'Hamburg']);
  await search();
  await drain();
  plays('Vale', ['2027-04-12', 'Bonn']);
  later(7);
  await search();
  await drain();
  same([await concerts(), (await toLookAt(at(), 10)).map((c) => short(c.city))], [['04-12 Bonn Hall: web'], ['Bonn']], 'is looked at where it is now');
  const [hamburg] = await prisma.searchClaim.findMany({ where: { city: `${P}Hamburg` } });
  same([await judge(hamburg.id, 'wrong', null, at()), await gone()], [{ isStored: false }, [[false, false]]], 'and a word on where it was says nothing of it');

  await section('a wrong one, and the artist plays elsewhere that day', 'store');
  await user('fan', ['Vale', 'Mire']);
  plays('Vale', ['2027-04-12', 'Hamburg']);
  plays('Mire', ['2027-04-20', 'Bonn']);
  await search();
  await drain();
  await judge((await prisma.searchClaim.findFirstOrThrow({ where: { day: day('2027-04-12') } })).id, 'wrong', null, at());
  plays('Vale', ['2027-04-12', 'Bonn']);
  plays('Mire', ['2027-04-12', 'Hamburg'], ['2027-04-20', 'Bonn']);
  later(7);
  await search();
  await drain();
  same([await concerts(), await gone()], [['04-12 Hamburg Hall: web web', '04-20 Bonn Hall: web'], [[true, true], [false, false]]], 'another artist’s page brings it back. Where Bonn is nobody knows yet: it may be the wrong one under another name');
  for (const [city, latitude, longitude] of [['Hamburg', 53.55, 10], ['Bonn', 50.73, 7.1]] as const) await prisma.cityMapping.updateMany({ where: { originalCity: `${P}${city}` }, data: { latitude, longitude } });
  later(7);
  await search();
  await drain();
  same([await concerts(), await gone()], [['04-12 Hamburg Hall: web web', '04-12 Bonn Hall: web', '04-20 Bonn Hall: web'], [[true, true], [false, false], [false, false]]], 'far away it is another one, and stored');
  same((await toLookAt(at(), 10)).map((c) => `${short(c.artist)} ${short(c.city)}`).sort(), ['Mire Bonn', 'Mire Hamburg', 'Vale Bonn'], 'both are to be looked at');
  const bonn = (await prisma.searchClaim.findFirstOrThrow({ where: { city: `${P}Bonn`, day: day('2027-04-12') }, orderBy: { id: 'desc' } })).id;
  const wrong = async () => (await prisma.concertSource.findMany({ where: { wrongAt: { not: null }, goneAt: { not: null } }, include: { concert: { include: { cityMapping: true } } } })).map((x) => short(x.concert.cityMapping.originalCity)).sort();
  const after = async (word: 'right' | 'wrong' | null) => [await judge(bonn, word, null, at()), await wrong()];
  same([await after('right'), await after('wrong'), await after(null)], [[{ isStored: false }, ['Hamburg']], [{ isStored: true }, ['Bonn', 'Hamburg']], [{ isStored: true }, ['Hamburg']]], 'what is said of it leaves the wrong one as it is, though an answer about it had been taken for that');
  const { concertId } = await prisma.concertSource.findFirstOrThrow({ where: { concert: { dateStart: day('2027-04-20') } } });
  await prisma.concertSource.updateMany({ where: { sourceId: { startsWith: 'web:' }, wrongAt: null, concert: { cityMapping: { originalCity: `${P}Bonn` } } }, data: { concertId } });
  same((await toLookAt(at(), 10)).length, 2, 'two that have been merged since are one');

  await section('and before anything is stored');
  await user('fan', ['Vale']);
  plays('Vale', ['2027-04-12', 'Hamburg'], ['2027-04-14', 'Bonn']);
  await search();
  same((await toLookAt(at(), 10)).map((c) => [short(c.city), c.concertId]).sort(), [['Bonn', null], ['Hamburg', null]], 'what would be new can be looked at, too');
  const { id: _, ...asked } = await prisma.searchAnswer.findFirstOrThrow({ where: { name: `${P}Vale` } });
  for (const name of ['Rust', 'Mire']) await prisma.searchAnswer.create({ data: { ...asked, artistId: null, name: `${P}${name}`, claims: { create: [{ day: day('2027-04-12'), city: `${P}Hamburg`, country: 'de', status: 'on', said: '{}', verdict: 'confirmed', fate: 'new', dry: true, seenAt: at() }] } } });
  same((await toLookAt(at(), 10)).length, 4, 'each artist’s own, also of those who are gone from the app');
  await prisma.searchAnswer.deleteMany({ where: { artistId: null } });
  await judge((await prisma.searchClaim.findFirstOrThrow({ where: { day: day('2027-04-14') } })).id, 'wrong', null, at());
  await mode('store');
  same((await search()).handed, 1, 'and what is wrong is never stored');
  await drain();
  same(await concerts(), ['04-12 Hamburg Hall: web'], 'only the other');

  console.log('— the numbers —');
  const all = await allNumbers(at(), 30, 2);
  same([all.numbers.asked, all.numbers.confirmed, all.numbers.judged, all.state.artists, all.versions.length, all.examples.judgedWrong.map((c) => short(c.city))], [1, 2, { right: 0, wrong: 1 }, 1, 1, ['Bonn']], 'come from the same rows');
  same(JSON.stringify(all).includes(`${P}fan`), false, 'and name no user');
  const [last] = await lastAnswers(5);
  same([short(last.name), last.claims.map((c) => short(c.city)), last.claims[0].urls], ['Vale', ['Hamburg', 'Bonn'], [tour('Vale')]], 'the last answers with their concerts and pages');
}

async function byHand() {
  await section('by hand');
  await user('fan', ['Vale', 'Mire', 'Rust']);
  same([(await search({ most: 2 })).asked, engine.asked.length], [2, 2], 'so many as were asked for');
}

async function main() {
  await money();
  await counted();
  await stored();
  await wrong();
  await asking();
  await judged();
  await byHand();
}
main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await wipe();
    await mode('off');
    await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
    await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
    await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: normalizeCity(P) } } });
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
