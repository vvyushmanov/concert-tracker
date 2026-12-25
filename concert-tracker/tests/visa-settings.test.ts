/**
 * The user's passport and visas (#219): how they are kept, what the settings page and a trip make of them, and how
 * the entry rules are renewed.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/visa-settings.test.ts
 */
import './require-test-db';
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { setHome } from '@/lib/homeCity';
import { runsHere } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { readAddress } from '@/lib/trips/address';
import { passportRules, refreshEntryRules, runEntryRules } from '@/lib/trips/entryRules';
import { loadTrip, type TripData } from '@/lib/trips/load';
import { visasFor } from '@/lib/trips/rules';
import { listTrips } from '@/lib/trips/saved';
import { getGoodWeeks } from '@/lib/trips/suggestions';
import { deleteVisas, getVisas, parseVisas, setVisas, visaFacts, visaPage, type VisaSettings } from '@/lib/trips/visaSettings';
import { SCHENGEN, type Own } from '@/lib/trips/visas';
import { FakeProvider } from './fake-provider';

process.env.AUTH_SECRET = 'visa-settings-test';

const P = '__test_visas_';
const now = Date.UTC(2027, 0, 6, 12) / 1000;
const day = (key: string) => parseDayKey(key)!;
const stamps = { createdAt: now, updatedAt: now };
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const made = { users: [] as number[], countries: [] as number[], artists: [] as number[] };
const own = (say: Own['say'], more: Partial<Own> = {}): Own => ({ say, until: null, weeks: null, ...more });

async function settings(me: number, other: number) {
  console.log('\nwhat a browser sends');
  const good: VisaSettings = { passport: 'tr', own: { [SCHENGEN]: own('have', { until: day('2027-05-01') }), gb: own('no'), jp: own('rules', { weeks: 2 }) } };
  eq(parseVisas(good), good, 'a passport and what they say');
  eq(parseVisas({ passport: 'tr', own: { gb: own('rules') } }), { passport: 'tr', own: {} }, '“as the rules say” is nothing to keep');
  for (const wrong of [null, 7, {}, { passport: 'tr' }, { passport: 'zz', own: {} }, { passport: 'TR', own: {} }, { passport: '__proto__', own: {} }, { passport: 'tr', own: [] }, { passport: 'tr', own: { zz: own('no') } },
    { passport: 'tr', own: { gb: null } }, { passport: 'tr', own: { gb: own('have') } }, { passport: 'tr', own: { gb: own('have', { until: day('2027-05-01') + 5 }) } }, { passport: 'tr', own: { gb: own('no', { until: DAY }) } },
    { passport: 'tr', own: { gb: { say: 'maybe' } } }, { passport: 'tr', own: { gb: own('visa', { weeks: 53 }) } }, { passport: 'tr', own: { gb: own('visa', { weeks: 1.5 }) } }]) {
    eq(parseVisas(wrong), null, `not ${JSON.stringify(wrong)}`);
  }

  console.log('\nhow it is kept');
  eq([await getVisas(me), (await visaPage(me)).mine, (await visaPage(me)).lost], [null, null, false], 'nothing at first');
  await setVisas(me, good);
  await setVisas(other, { passport: 'at', own: {} });
  eq(await getVisas(me), good, 'stored and read again');
  const row = await prisma.userSetting.findFirstOrThrow({ where: { userId: me, key: 'TRIP_VISAS' } });
  // Long words only: two letters turn up in random bytes by chance
  eq(/schengen|passport/.test(Buffer.from(row.value, 'base64url').toString('latin1')) || row.value.includes('{'), false, 'not readable in a copy of the database');
  const page = (await visaPage(me)).mine!;
  eq([page.info.name, page.rows[0].name, page.rows.map((r) => r.area).filter((a) => ['gb', 'jp'].includes(a)), page.more.some((m) => m.area === 'gb')], ['Turkey', 'Schengen countries', ['jp', 'gb'], false], 'the settings page: Schengen first, then what they say something of');
  const kosovo: VisaSettings = { passport: 'xk', own: { xk: own('no') } };
  eq([parseVisas(kosovo), (await visaPage(other)).mine!.more.find((m) => m.area === 'xk')?.name, (await visaPage(me)).passports.find((c) => c.code === 'xk')?.name], [kosovo, 'Kosovo', 'Kosovo'], 'Kosovo has no code of ISO’s, and is a country and a passport all the same');
  eq([page.more.some((m) => m.area === 'fr'), page.rows.some((r) => r.area === 'fr')], [true, false], 'a single Schengen country can be added');
  process.env.AUTH_SECRET = 'another';
  eq([await getVisas(me), (await visaPage(me)).lost, await visaFacts(me)], ['lost', true, null], 'after a change of the secret it is lost, and the page says so');
  process.env.AUTH_SECRET = 'visa-settings-test';
  await deleteVisas(me);
  eq([await getVisas(me), await getVisas(other)], [null, { passport: 'at', own: {} }], 'deleted: nothing is left, and nobody else’s is touched');
}

async function trips(me: number, other: number) {
  const country = async (name: string, code: string) => {
    const c = await prisma.country.upsert({ where: { code }, create: { name, code, ...stamps }, update: {} });
    if (c.createdAt === now) made.countries.push(c.id);
    return c.id;
  };
  const city = async (name: string, countryId: number, latitude: number, longitude: number) => {
    const { id } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId, ...stamps } });
    return { countryId, cityMappingId: (await prisma.cityMapping.create({ data: { originalCity: P + name, countryId, cityNormalizedId: id, latitude, longitude, source: 'manual', ...stamps } })).id };
  };
  const wien = await city('Wien', await country('Austria', 'at'), 48.2082, 16.3738), istanbul = await city('Istanbul', await country('Turkey', 'tr'), 41.01, 28.98);
  const show = async (name: string, where: typeof wien, on: string) => {
    const a = await prisma.artist.create({ data: { name: P + name, ...stamps } });
    made.artists.push(a.id);
    for (const userId of [me, other]) await prisma.userArtist.create({ data: { userId, artistId: a.id, playcount: 50, ...stamps } });
    return (await prisma.concert.create({ data: {
      eventName: P + name, eventUrl: `https://test.local/${P}${name}`, dateStart: day(on), dateEnd: day(on), venue: 'Hall', ...where,
      performers: '[]', ticketLinks: '[]', ...stamps, artists: { create: { artistId: a.id, isPrimary: true, createdAt: now } },
    } })).id;
  };
  const [alder] = [await show('Alder', wien, '2027-04-13'), await show('Birch', wien, '2027-04-15')];
  await show('Cedar', istanbul, '2027-05-11');
  await show('Dogwood', istanbul, '2027-05-13');
  for (const userId of [me, other]) await setHome(userId, { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 });

  console.log('\ntwo users on the same trip');
  const address = readAddress(new URLSearchParams({ out: '2027-04-10', back: '2027-04-18', picks: String(alder) }));
  const load = async (userId: number) => (await loadTrip(userId, address, now)) as TripData;
  const states = async (userId: number) => {
    const { rules, concerts, passport } = await load(userId);
    return [passport?.name ?? null, ...visasFor({ out: day('2027-04-10'), back: day('2027-04-18'), picks: concerts.filter((c) => c.id === alder) }, rules).map((v) => `${v.entry.area} ${v.state}`)];
  };
  await setHome(me, { name: 'Casablanca, Morocco', lat: 33.57, lon: -7.59 });
  eq(await states(me), [null], 'no passport: no word');
  await setVisas(me, { passport: 'tr', own: {} });
  eq([await states(me), await states(other)], [['Turkey', 'schengen need'], ['Austria', 'schengen free']], 'each has the word for their own passport');
  await setVisas(me, { passport: 'tr', own: { [SCHENGEN]: own('have', { until: day('2027-04-17') }) } });
  eq(await states(me), ['Turkey', 'schengen need'], 'a visa that ends before the trip counts as none');
  await setVisas(me, { passport: 'tr', own: { [SCHENGEN]: own('have', { until: day('2027-04-18') }) } });
  eq(await states(me), ['Turkey', 'schengen have'], 'one that lasts does');

  console.log('\nsaved trips and good weeks');
  const trip = await prisma.trip.create({ data: { userId: me, name: 'Spring', dayOut: day('2027-04-10'), dayBack: day('2027-04-18'), ...stamps, concerts: { create: [{ concertId: alder, must: true }] } } });
  const saved = async () => (await listTrips(me, now)).coming[0].now?.visa;
  eq(await saved(), { state: 'have', by: null }, 'a saved trip carries the word');
  await prisma.trip.delete({ where: { id: trip.id } });
  await setVisas(me, { passport: 'tr', own: {} });
  const weeks = async (easy = false) => (await getGoodWeeks(me, now, easy))!.map((w) => `${concertDayKey(w.out)} ${w.visa?.state}${w.visa?.by ? ` ${concertDayKey(w.visa.by)}` : ''}`).sort();
  eq(await weeks(), ['2027-04-10 need 2027-02-27', '2027-05-08 free'], 'a week says by when to apply');
  eq(await weeks(true), ['2027-05-08 free'], 'only those that take no new visa');
  await setVisas(me, { passport: 'tr', own: { [SCHENGEN]: own('no') } });
  eq(await weeks(), ['2027-05-08 free'], 'none where they won’t go');
  await deleteVisas(me);
  eq(await weeks(), ['2027-04-10 undefined', '2027-05-08 undefined'], 'without a passport all of them, without a word');
}

async function refresh() {
  console.log('\nthe rules are renewed');
  await prisma.entryRules.deleteMany();
  const provider = new FakeProvider();
  const codes = Array.from({ length: 170 }, (_, i) => String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26)));
  const page = (revision: string, status: string) => ({ source_revision: revision, records: codes.map((destination) => ({ destination, area: null, status, alternative_statuses: [], allowed_stay_days: null, notes: null })) });
  const before = (await passportRules('tr'))!;
  /** A day after the copy that comes with the app, whenever that is made anew. */
  const anew = before.asOf + DAY;
  const listed = (code: string, revision: string) => ({ source_url: `https://en.wikipedia.org/wiki/Visa_requirements_for_${code}_citizens`, source_revision: revision, source_timestamp: new Date(anew * 1000).toISOString() });
  let index: Record<string, object> = {};
  let files: Record<string, unknown> = {};
  provider.answer = (url) => {
    const name = url.pathname.split('/Visa-requirements/')[1];
    if (name === 'index.json') return { json: { generated_at: '2027-01-04T00:00:00Z', passports: index } };
    return name in files ? { json: files[name] } : { status: 404, text: 'no' };
  };
  const asked = () => provider.asked.splice(0).map((a) => a.url.pathname.split('/').pop());
  const run = () => refreshEntryRules({ tag: '[t]' }, now);

  index = { TR: listed('TR', 'new'), QQ: listed('QQ', '1') };
  files = { 'passports/TR.json': page('new', 'visa_free') };
  eq(await run(), { outcome: 'DONE', summary: '1 passports, 1 with a new article, 1 stored', error: null }, 'an article that was read anew is stored');
  eq(asked(), ['index.json', 'TR.json'], 'and only that one is asked for');
  const after = (await passportRules('tr'))!;
  eq([after.asOf, after.rules.aa?.word], [anew, 'free'], 'it counts from now on');
  await run();
  eq(asked(), ['index.json'], 'the next day: nothing new');
  await prisma.entryRules.update({ where: { passport: 'tr' }, data: { asOf: before.asOf - DAY } });
  eq((await passportRules('tr'))!.asOf, before.asOf, 'a copy in the app that is younger counts instead');

  index = { TR: listed('TR', 'newer'), AT: listed('AT', 'a2') };
  files = { 'passports/TR.json': page('new', 'visa_required'), 'passports/AT.json': page('a2', 'visa_free') };
  const half = await run();
  eq([half.outcome, half.error], ['PARTIAL', 'tr: ' + half.error?.slice(4)], `a page that isn’t the one of the list is left out: ${half.error}`);
  eq((await prisma.entryRules.findMany({ orderBy: { passport: 'asc' } })).map((r) => `${r.passport} ${r.revision}`), ['at a2', 'tr new'], 'and the rest is stored');
  asked();
  index = Object.fromEntries(['TR', 'DE', 'FR', 'IT', 'ES'].map((c) => [c, listed(c, 'z')]));
  files = {};
  eq([(await run()).outcome, asked().filter((f) => f !== 'index.json').length <= 3], ['FAILED', true], 'three that fail in a row: it stops');
  provider.answer = () => ({ text: '<html>' });
  eq((await run()).outcome, 'FAILED', 'a list that is none');
  eq((await passportRules('tr'))!.asOf > 0, true, 'and there are rules all the same');

  console.log('\nthe job');
  index = {};
  provider.answer = () => ({ json: { generated_at: '2027-01-04T00:00:00Z', passports: index } });
  const old = await refreshEntryRules({ tag: '[t]' }, Date.UTC(2027, 0, 4) / 1000 + 61 * DAY);
  eq([(await run()).error, old.outcome, old.error?.endsWith('since 2027-01-04')], [null, 'DONE', true], 'a source that has gone quiet for two months: it says so');
  await runEntryRules();
  while (runsHere('entry-rules').length > 0) await new Promise((r) => setTimeout(r, 10)); // its end is written behind its back
  const { outcome, startedBy } = await prisma.jobRun.findFirstOrThrow({ where: { job: 'entry-rules' } });
  eq([outcome, startedBy], ['DONE', 'schedule'], 'a run has a row');
  eq([await passportRules('zz'), await passportRules('constructor')], [null, null], 'a passport nobody has');
}

async function run() {
  const user = async (name: string) => {
    const u = await prisma.user.create({ data: { username: P + name, hashedPassword: '', ...stamps } });
    made.users.push(u.id);
    return u.id;
  };
  const [me, other] = [await user('me'), await user('other')];
  await settings(me, other);
  await trips(me, other);
  const last = await user('last');
  await setVisas(last, { passport: 'tr', own: {} });
  await prisma.user.delete({ where: { id: last } });
  eq(await prisma.userSetting.count({ where: { userId: last } }), 0, 'deleted with the account');
  await refresh();
}

run()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    await prisma.entryRules.deleteMany();
    await prisma.jobRun.deleteMany({ where: { job: 'entry-rules' } });
    await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
    await prisma.artist.deleteMany({ where: { id: { in: made.artists } } });
    await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
    await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
    await prisma.country.deleteMany({ where: { id: { in: made.countries } } });
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nall passed');
    process.exit(failed ? 1 : 0);
  });
