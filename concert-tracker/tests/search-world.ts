/**
 * A made-up world for the tests of the concert search (concert-search.test.ts, search-at-once.test.ts): users and whom they
 * follow, an engine that says what it is told to, pages that have it, and a clock that is moved. Nothing is opened or paid.
 */
import './require-test-db';
import type { Prisma } from '@prisma/client';
import { drainLoop } from '@/app/api/ingest/worker';
import type { Answer, Bill, Engine, Failure } from '@/lib/concertSearch/engine';
import { searchNow } from '@/lib/concertSearch/job';
import type { Named, Question } from '@/lib/concertSearch/question';
import { SEARCH_KEYS } from '@/lib/concertSearch/settings';
import { parseDayKey } from '@/lib/concertDates';
import { SEARCH_BATCH } from '@/lib/crawlCoverage';
import { normalizeCity } from '@/lib/ingest/city';
import { writePage } from '@/lib/ingest/page';
import type { Opened } from '@/lib/pageCheck/openPage';
import { prisma } from '@/lib/prisma';
import { FakeProvider } from './fake-provider';

process.env.INGEST_WORKER_ENABLED = 'false'; // the queue is drained here, when the test says so
export const P = '__test_search_';
export const DAY = 86400;
export const START = Date.UTC(2027, 0, 4, 9) / 1000;
export const tally = { passed: 0, failed: 0 };
export const same = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  g === w ? tally.passed++ : tally.failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n     got  ${g}\n     want ${w}`);
};
export const day = (key: string) => parseDayKey(key)!;
export const short = (s: string) => s.replaceAll(P, '');

// -- the world ----------------------------------------------------------------------

export const musicbrainz = new FakeProvider();
export const at = () => musicbrainz.now / 1000;
export const later = (days: number) => { musicbrainz.now += days * DAY * 1000; };

export type Show = [day: string, city: string, more?: Partial<Named>];
export const tour = (band: string) => `https://${band.toLowerCase()}.example/tour`;
export const FULL: Bill = { price: 24_000, guessed: false, inputTokens: 90_000, cacheWrites: 0, cacheReads: 0, outputTokens: 900, searches: 1, fetches: 1 };
export const PRICE = 80_000;

export class FakeEngine implements Engine {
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
export let engine = new FakeEngine();
/** What each page has; nothing: it isn't there. */
export const site = new Map<string, Show[] | string>();
/** What a page calls its band, if not as we do. */
export const calledThere = new Map<string, string>();
export const open = async (url: string): Promise<Opened> => {
  const has = site.get(url);
  if (has === undefined || typeof has === 'string') return { kind: 'unopened', why: has ?? 'HTTP 404', again: has?.startsWith('HTTP 5') ?? false };
  const band = calledThere.get(url) ?? P + new URL(url).hostname.split('.')[0];
  return { kind: 'page', url, on: new Date(musicbrainz.now).toISOString().slice(0, 10), html: `<html><head><title>${band} – Official Website</title></head><body><h1>${band} on tour</h1>
    ${has.map(([d, city, more]) => `<div class="row"><span>${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}</span> <span>${P}${city}</span> <span>Hall</span>${(more?.with ?? []).map((who) => ` <span>${who}</span>`).join('')}</div>`).join('\n')}</body></html>` };
};
/** An answer whose pages have all of it. */
export function plays(band: string, ...shows: Show[]) {
  engine.says.set(band, shows);
  site.set(tour(band), shows);
}

export const mode = (value: string, more: Record<string, string> = {}) => Promise.all(Object.entries({ CONCERT_SEARCH: value, CONCERT_SEARCH_KEY: 'made-up', ...more }).map(([key, v]) =>
  prisma.setting.upsert({ where: { key }, update: { value: v }, create: { key, value: v, valueType: 'string', createdAt: 0, updatedAt: 0 } })));
export async function user(name: string, bands: string[], since = START - 100 * DAY) {
  const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', createdAt: since, updatedAt: since } });
  for (const band of bands) {
    const artist = await prisma.artist.upsert({ where: { name: P + band }, update: {}, create: { name: P + band, createdAt: since, updatedAt: since } });
    await prisma.userArtist.create({ data: { userId: id, artistId: artist.id, createdAt: since, updatedAt: since } });
  }
  return id;
}
const { log, warn, error } = console;
let quiet = 0; // several at the same time
export async function quietly<T>(work: () => Promise<T>): Promise<T> {
  quiet++;
  for (const level of ['log', 'warn', 'error'] as const) console[level] = () => {};
  try { return await work(); } finally { if (--quiet === 0) Object.assign(console, { log, warn, error }); }
}
export const search = (options: Parameters<typeof searchNow>[1] = {}) => quietly(() => searchNow({ engine, tag: '[t]', open }, { mayStore: true, ...options }));
export const drain = () => quietly(drainLoop);
/** The crawl's page of a show. */
export const crawl = (number: number, band: string, key: string, city: string, more: object = {}) => quietly(() => writePage([{
  event_url: `https://en.concerts-metal.com/concert_-_${P}x-${9_700_000 + number}.html`, event_name: `${P}${band}`, date_start: key, date_end: key, venue: 'TBD', city: P + city, country: 'Germany',
  performers: [P + band], ticket_links: [], ...more,
}], { observedAt: at(), tag: '[t]' }));

export const ours = { artists: { some: { artist: { name: { startsWith: P } } } } } satisfies Prisma.ConcertWhereInput;
export const concerts = async () => (await prisma.concert.findMany({ where: ours, orderBy: [{ dateStart: 'asc' }, { id: 'asc' }], include: { cityMapping: true, sources: { orderBy: { sourceId: 'asc' } } } }))
  .map((c) => `${new Date(c.dateStart * 1000).toISOString().slice(5, 10)} ${short(c.cityMapping.originalCity)} ${c.venue}: ${c.sources.map((s) => s.sourceId.split(':')[0]).join(' ')}`);
export const claims = async () => (await prisma.searchClaim.findMany({ orderBy: { id: 'asc' }, include: { answer: true } }))
  .map((c) => `${short(c.answer.name)} ${short(c.city)}: ${c.verdict}${c.why ? ` (${c.why})` : ''}${c.fate ? `, ${c.fate}${c.dry ? ' (dry)' : ''}` : ''}${c.changed ? ` +${c.changed}` : ''}`);
export const answers = () => prisma.searchAnswer.findMany({ orderBy: { id: 'asc' } });

export async function wipe() {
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
export async function section(title: string, how = 'keep') {
  await wipe();
  await mode(how);
  console.log(`— ${title} —`);
}

/** Runs them, and leaves the database as it was. */
export async function finish(main: () => Promise<void>): Promise<never> {
  await main().catch((e) => { tally.failed++; console.error(e); });
  await wipe();
  await mode('off');
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: normalizeCity(P) } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } }); // after its cities
  await prisma.$disconnect();
  console.log(`\n${tally.passed} passed, ${tally.failed} failed`);
  process.exit(tally.failed ? 1 : 0);
}
