/**
 * Integration test for the coordinates of new cities (lib/cityCoords.ts), the search for a home
 * city (lib/placeSearch.ts), and the pause of a provider that both keep to (lib/providers/guard.ts).
 * Nominatim is tests/fake-provider.ts. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/city-coords.test.ts
 */
import './require-test-db';
import { startCityCoords } from '@/app/api/ingest/worker';
import { lookUpCoords } from '@/lib/cityCoords';
import { searchPlaces } from '@/lib/placeSearch';
import { prisma } from '@/lib/prisma';
import { ProviderGuard } from '@/lib/providers/guard';
import { found, notFound, retryable, type Lookup } from '@/lib/providers/lookup';
import { FakeProvider, type Answer } from './fake-provider';

const P = '__test_coords_';
const HOUR = 3600;
let passed = 0;
let bad = 0;
const real = { log: console.log, warn: console.warn, error: console.error };
let said: string[] = [];
const keep = (...a: unknown[]) => void said.push(a.join(' '));
Object.assign(console, { log: keep, warn: keep, error: keep });
const title = (t: string) => real.log(`— ${t} —`);
const check = (ok: boolean, m: string) => { ok ? passed++ : bad++; real.log(`  ${ok ? '✅' : '❌'} ${m}`); };
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  check(g === w, g === w ? m : `${m}\n       got  ${g}\n       want ${w}`);
};

const http = new FakeProvider();
const nowS = () => Math.floor(http.now / 1000);
const stamp = { createdAt: 1, updatedAt: 1 };
const PLACE: Answer = { json: [{ lat: '52.5', lon: '13.4' }] };
const NONE: Answer = { json: [] };
const DOWN: Answer = { status: 500, text: '' };

const pauseOf = async (provider = 'nominatim') => (await prisma.providerCooldown.findUnique({ where: { provider } }))?.nextAttemptAt ?? null;
const unpause = () => prisma.providerCooldown.deleteMany({});
const rename = (from: string, to: string) => prisma.$executeRawUnsafe(`RENAME TABLE \`${from}\` TO \`${to}\``);

async function cleanup() {
  await rename('ProviderCooldown_away', 'ProviderCooldown').catch(() => {});
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await unpause();
  await prisma.jobRun.deleteMany({ where: { job: 'coords' } });
}

/** Cities without coordinates, in this order → their ids. */
async function cities(...names: string[]): Promise<Record<string, number>> {
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { name: 'Germany' } });
  const ids: Record<string, number> = {};
  for (const name of names) ids[name] = (await city(name, countryId)).id;
  return ids;
}
async function city(name: string, countryId: number) {
  const of = { normalizedCity: P + name, countryId };
  const { id: cityNormalizedId } = await prisma.cityNormalized.upsert({ where: { normalizedCity_countryId: of }, create: { ...of, ...stamp }, update: {} });
  return prisma.cityMapping.create({ data: { originalCity: P + name, countryId, cityNormalizedId, source: 'text_normalized', ...stamp } });
}
const stored = async (id: number) => {
  const c = await prisma.cityMapping.findUniqueOrThrow({ where: { id } });
  return c.latitude !== null ? [c.latitude, c.longitude, c.source] : c.coordsCheckedAt !== null ? 'checked' : 'waits';
};
const all = async (ids: Record<string, number>) => Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([name, id]) => [name, await stored(id)])));
const run = (signal?: AbortSignal) => { said = []; return lookUpCoords('[t]', signal, { originalCity: { startsWith: P } }); };
const askedFor = () => http.asked.map(({ url }) => url.searchParams.get('q')!.replace(P, '').split(',')[0]);
/** Answers by the name of the city. */
const answer = (by: (name: string) => Answer | Promise<Answer>) => { http.answers(NONE); http.answer = (url) => by(url.searchParams.get('q')!.replace(P, '').split(',')[0]); };

async function guards() {
  title('when a provider is left alone');
  const load = () => ProviderGuard.load('nominatim', 'Nominatim', '[t]');
  const down = retryable('HTTP 500 (server error)', { status: 500 });
  const refused = retryable('HTTP 503 (server error)', { status: 503, retryAfter: 1 });
  const all = async (guard: ProviderGuard, ...results: Lookup<unknown>[]) => { for (const r of results) await guard.record(r); return guard; };

  let guard = await all(await load(), down, down, found(1), down, down, notFound('x'), down, down);
  eq([await guard.blocked(), await pauseOf()], [false, null], 'failures with an answer in between are no outage');
  await guard.record(down);
  eq([await guard.blocked(), await pauseOf()], [true, nowS() + 900], 'three in a row are: it is left alone for 15 minutes');
  guard.skip(4);
  const until = new Date((nowS() + 900) * 1000).toISOString().slice(0, 19).replace('T', ' ');
  eq(guard.problem(), `Nominatim: 7 call(s) failed, 4 lookup(s) skipped (paused until ${until} UTC: 3 failure(s) in a row, last: HTTP 500 (server error))`, 'the job can say so');
  guard = await load();
  eq([await guard.blocked(), guard.problem()], [true, null], 'the next run keeps to it');
  http.now += 890_000;
  http.waits = [];
  eq([await (await load()).blocked(undefined, false), await guard.blocked(), http.waits], [true, false, [10]], 'its last seconds are waited out, unless somebody waits');

  await unpause();
  await all(await load(), retryable('HTTP 429 (rate limited)', { status: 429, retryAfter: 2 * HOUR }));
  eq(await pauseOf(), nowS() + 2 * HOUR, 'one that asks for two hours gets them at once');
  await all(await ProviderGuard.load('other', 'Other', '[t]'), down, down, down);
  await prisma.$executeRaw`UPDATE ProviderCooldown SET nextAttemptAt = ${nowS() + 5 * HOUR} WHERE provider = 'other'`;
  await prisma.$executeRaw`UPDATE ProviderCooldown SET nextAttemptAt = ${nowS() - 1} WHERE provider = 'nominatim'`;
  guard = await load();
  await prisma.$executeRaw`UPDATE ProviderCooldown SET nextAttemptAt = ${nowS() + 5 * HOUR} WHERE provider = 'nominatim'`;
  await all(guard, down, down, down);
  eq(await pauseOf(), nowS() + 5 * HOUR, 'the longer pause of another job stays');
  await unpause();
  await all(await load(), retryable('x', { status: 429, retryAfter: 72 * HOUR }));
  eq(await pauseOf(), nowS() + 24 * HOUR, 'nobody is left alone for more than a day');

  await unpause();
  http.waits = [];
  await all(await load(), retryable('x', { status: 429, retryAfter: 12 }));
  eq([http.waits, await pauseOf()], [[12], null], 'a few seconds are waited');
  await (await load()).record(retryable('x', { status: 429, retryAfter: 12 }), undefined, false);
  eq([http.waits, await pauseOf()], [[12], nowS() + 12], 'or left to the next one, if somebody waits');

  await unpause();
  guard = await all(await load(), ...Array(9).fill(refused));
  eq([await guard.blocked(), await pauseOf()], [false, null], 'turned away nine times: it is only busy (#157)');
  await guard.record(refused);
  eq([await guard.blocked(), await pauseOf()], [true, nowS() + 900], 'the tenth time is enough');

  await unpause();
  guard = await all(await load(), { kind: 'config_error', detail: 'HTTP 400', status: 400 });
  eq(await guard.blocked(), false, 'a wrong request says nothing about the others');
  await guard.record({ kind: 'config_error', detail: 'HTTP 403', status: 403 });
  eq([await guard.blocked(), await pauseOf(), guard.problem()], [true, null, 'Nominatim: 2 call(s) failed (key refused: HTTP 403)'], 'a refused key ends it for this run only');

  guard = await load();
  await prisma.providerCooldown.create({ data: { provider: 'nominatim', nextAttemptAt: nowS() + HOUR, reason: 'x', updatedAt: 1 } });
  eq(await guard.blocked(), false, 'another job pauses it meanwhile');
  http.now += 60_000;
  eq(await guard.blocked(), true, 'a minute later it is noticed');

  await rename('ProviderCooldown', 'ProviderCooldown_away');
  guard = await all(await load(), down, down, down).finally(() => rename('ProviderCooldown_away', 'ProviderCooldown'));
  check(await guard.blocked() && guard.problem()!.includes('its pause could not be read or stored'), 'without the table it still keeps to its own pause, and says so');
  await unpause();
}

async function coordinates() {
  title('coordinates of new cities');
  let ids = await cities('known', 'unknown', 'third');
  answer((name) => (name === 'unknown' ? NONE : PLACE));
  eq(await run(), { outcome: 'DONE', summary: '2 of 3 cities got coordinates', error: null }, 'all were asked about');
  eq(await all(ids), { known: [52.5, 13.4, 'geocoded'], unknown: 'checked', third: [52.5, 13.4, 'geocoded'] }, 'what is known is stored, and what is not known, too');
  eq(await run(), { outcome: 'DONE', summary: 'every city had been looked up', error: null }, 'then there is nothing to do');
  await prisma.cityMapping.update({ where: { id: ids.unknown }, data: { coordsCheckedAt: Math.floor(Date.now() / 1000) - 31 * 24 * HOUR } });
  answer(() => PLACE);
  await run();
  eq([askedFor(), await stored(ids.unknown)], [['unknown'], [52.5, 13.4, 'geocoded']], 'an unknown one is asked about again after a month');

  ids = await cities('a', 'b', 'c', 'd', 'e');
  answer((name) => (name === 'a' ? PLACE : DOWN));
  let r = await run();
  eq([r.outcome, r.summary], ['PARTIAL', '1 of 4 cities got coordinates'], 'Nominatim goes down');
  check(/^Nominatim: 3 call\(s\) failed, 1 lookup\(s\) skipped \(paused until .* UTC: 3 failure\(s\) in a row, last: HTTP 500 \(server error\)\)$/.test(r.error!), `and the run says so (${r.error})`);
  eq([await all(ids), http.asked.length], [{ a: [52.5, 13.4, 'geocoded'], b: 'waits', c: 'waits', d: 'waits', e: 'waits' }, 10], 'nothing is stored for the rest, three tries each, and the last one is not asked about');
  http.answers(PLACE);
  http.now -= HOUR * 1000;
  r = await run();
  eq([r.outcome, r.summary, http.asked.length], ['PARTIAL', '0 of 0 cities got coordinates', 0], 'the next run comes too early');
  await unpause();
  answer(() => ({ text: '<html>' }));
  r = await run();
  eq([r.outcome, await stored(ids.b)], ['PARTIAL', 'waits'], 'a page in place of an answer is a failure, too');
  await unpause();

  title('other jobs change the cities meanwhile');
  ids = await cities('changed', 'pinned', 'moved', 'nowhere', 'last');
  const { cityNormalizedId, countryId } = await prisma.cityMapping.findUniqueOrThrow({ where: { id: ids.last } });
  let late = 0;
  answer(async (name) => {
    const change = (data: object) => prisma.cityMapping.update({ where: { id: ids[name] }, data });
    if (name === 'changed' || name === 'nowhere') await change({ updatedAt: 2 });
    if (name === 'pinned') await change({ latitude: 1, longitude: 2, source: 'manual' });
    if (name === 'moved') await change({ cityNormalizedId });
    if (name === 'last' && !late) late = (await city('late', countryId)).id;
    return name === 'nowhere' ? NONE : PLACE;
  });
  r = await run();
  eq(await all(ids), { changed: [52.5, 13.4, 'geocoded'], pinned: [1, 2, 'manual'], moved: 'waits', nowhere: 'checked', last: [52.5, 13.4, 'geocoded'] },
    'coordinates set meanwhile stay, and a name that belongs to another city now gets none');
  check(late > 0 && Array.isArray(await stored(late)), 'a city that came in meanwhile is looked up, too');
  eq([r.outcome, r.summary], ['DONE', '3 of 6 cities got coordinates'], 'that is no failure');

  title('a run that is stopped, or can not save');
  ids = await cities('one', 'two', 'three', 'four');
  const stop = new AbortController();
  answer((name) => { if (name === 'three') stop.abort(); return name === 'two' ? NONE : PLACE; });
  eq(await run(stop.signal), { outcome: 'PARTIAL', summary: '1 of 3 cities got coordinates', error: 'stopped at its deadline' }, 'says how far it has come');
  eq(await all(ids), { one: [52.5, 13.4, 'geocoded'], two: 'checked', three: 'waits', four: 'waits' }, 'and has stored what it knew');
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${P}full BEFORE UPDATE ON CityMapping FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'the disk is full'`);
  answer(() => PLACE);
  r = await run().finally(() => prisma.$executeRawUnsafe(`DROP TRIGGER ${P}full`));
  eq([r, askedFor()], [{ outcome: 'FAILED', summary: '0 of 2 cities got coordinates', error: '2 answer(s) could not be saved' }, ['three', 'four']], 'a database that takes nothing: failed');
  check(said.some((l) => l.includes('the disk is full')), 'the reason is in the log');
  await run();
  eq([await stored(ids.three), await stored(ids.four)], Array(2).fill([52.5, 13.4, 'geocoded']), 'the next run saves them');

  title('a whole new country');
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityMapping.createMany({ data: Array.from({ length: 230 }, (_, i) => ({ originalCity: `${P}${i}`, countryId, cityNormalizedId, source: 'text_normalized' as const, ...stamp })) });
  answer(() => PLACE);
  eq((await run()).summary, '230 of 230 cities got coordinates', 'however many there are');
  eq([Math.min(...http.waits), Math.max(...http.waits), http.waits.length], [1.1, 1.1, 229], 'one every 1.1 s');
}

async function search() {
  title('the search for a home city');
  await unpause();
  http.answers({ json: [{ lat: '38.71', lon: '-9.14', name: 'Lisbon', address: { country: 'Portugal' } }] });
  eq(await searchPlaces('lisbon'), { outcome: 'found', places: [{ name: 'Lisbon, Portugal', lat: 38.71, lon: -9.14 }] }, 'found');
  http.answers(NONE);
  eq(await searchPlaces('xyz'), { outcome: 'not_found', places: [] }, 'nothing by that name');
  http.answers(DOWN);
  eq([(await searchPlaces('lisbon')).outcome, http.asked.length], ['failed', 1], 'no answer: said at once');
  http.answers({ status: 429, text: '', headers: { 'Retry-After': '10' } });
  eq([(await searchPlaces('lisbon')).outcome, http.waits, await pauseOf()], ['paused', [], nowS() + 10], 'turned away: said at once, and stored for the next one');
  http.answers(PLACE);
  http.now -= HOUR * 1000;
  eq([(await searchPlaces('lisbon')).outcome, http.asked.length], ['paused', 0], 'during the pause it is not asked');
  await unpause();
  http.answers(NONE);
  const outcomes = (await Promise.all(Array.from({ length: 7 }, () => searchPlaces('x')))).map((r) => r.outcome);
  eq(outcomes, [...Array(5).fill('not_found'), 'busy', 'busy'], 'five at once, the others are told to wait');
  eq((await searchPlaces('x')).outcome, 'not_found', 'and may come again');
}

/** The worker's side: a run that didn't do its work is run again in half an hour, four times at most. */
async function again() {
  title('after a crawl');
  await unpause();
  const due = await prisma.cityMapping.count({ where: { latitude: null, originalCity: { not: { startsWith: P } } } });
  eq(due, 0, 'the test database has no other city to look up');
  const retries: (() => void)[] = [];
  const later = globalThis.setTimeout;
  globalThis.setTimeout = ((then: () => void, ms: number, ...rest: unknown[]) =>
    (ms === 30 * 60_000 ? (retries.push(then), { unref() {} }) : later(then, ms, ...rest))) as typeof setTimeout;
  const until = async (what: () => Promise<boolean>) => { for (let i = 0; i < 300 && !(await what()); i++) await new Promise((r) => later(r, 10)); };
  const runs = () => prisma.jobRun.findMany({ where: { job: 'coords' }, orderBy: { id: 'asc' }, select: { outcome: true, summary: true } });
  /** Start one and wait until it is written down → the retry it asked for. */
  const ends = async (start: () => void) => {
    const before = (await runs()).length;
    retries.length = 0;
    start();
    await until(async () => { const now = await runs(); return now.length > before && now.every((r) => r.outcome !== 'RUNNING'); });
    await new Promise((r) => later(r, 20));
    return retries.at(-1);
  };
  try {
    await prisma.jobRun.deleteMany({ where: { job: 'coords' } });
    const ids = await cities('late');
    http.answers(DOWN);
    const retry = await ends(startCityCoords);
    eq((await runs())[0], { outcome: 'PARTIAL', summary: '0 of 1 cities got coordinates' }, 'the run is noted');
    http.answers(PLACE);
    await unpause();
    check(retry !== undefined && (await ends(retry)) === undefined, 'one that failed is run again in half an hour; that one does its work');
    eq([(await runs())[1].outcome, await stored(ids.late)], ['DONE', [52.5, 13.4, 'geocoded']], 'and the city has its coordinates');

    await cities('never');
    http.answers(DOWN);
    let next: (() => void) | undefined = startCityCoords;
    let tries = -1;
    for (; next && tries < 10; tries++) next = await ends(next);
    eq(tries, 4, 'one that fails every time: four more, then it waits for the next crawl');
  } finally {
    globalThis.setTimeout = later;
  }
}

async function main() {
  await cleanup();
  await prisma.country.upsert({ where: { name: 'Germany' }, create: { name: 'Germany', code: 'de', ...stamp }, update: {} });
  await guards();
  await coordinates();
  await search();
  await again();
}

const alive = setInterval(() => {}, 1000);
main()
  .catch((e) => { bad++; real.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    clearInterval(alive);
    real.log(`\n${passed} passed, ${bad} failed`);
    process.exit(bad ? 1 : 0);
  });
