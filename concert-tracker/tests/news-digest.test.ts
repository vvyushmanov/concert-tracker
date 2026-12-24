/**
 * Integration test for the message after a crawl (#9): who is told what, once.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/news-digest.test.ts
 */
import './require-test-db';
import { prisma } from '@/lib/prisma';
import { DEFAULT_NEWS_RULES, type NewsRules } from '@/lib/newsRules';
import { changeNewsRules, getDigest, getNewsRules, getNewsSettings, tellEverybody } from '@/lib/newsDigest';
import { tellUsers } from '@/lib/trips/reminders';

const P = '__test_digest_';
const DAY = 86_400;
const now = Math.floor(Date.now() / 1000);
const start = now - 20 * DAY;

const log = console.log;
console.log = (...line) => { if (!String(line[0]).startsWith('[news]')) log(...line); };

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function cleanup() {
  await prisma.artistConcert.deleteMany({ where: { concert: { eventName: { startsWith: P } } } });
  await prisma.userConcert.deleteMany({ where: { concert: { eventName: { startsWith: P } } } });
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } }); // aliases go with it
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // follows, settings and notifications too
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
}

async function main() {
  await cleanup();
  const at = (t: number) => ({ createdAt: t, updatedAt: t });
  const place = async (name: string, code: string, spot: { latitude: number; longitude: number } | null) => {
    const country = await prisma.country.create({ data: { name: P + name, code, ...at(start) } });
    const normalized = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...at(start) } });
    const city = await prisma.cityMapping.create({
      data: { originalCity: P + name, countryId: country.id, cityNormalizedId: normalized.id, source: 'manual', ...spot, ...at(start) },
    });
    return { countryId: country.id, cityMappingId: city.id };
  };
  // Porto is 270 km from Lisbon, Oslo 2,700
  const near = await place('near', 'qa', { latitude: 41.15, longitude: -8.61 });
  const far = await place('far', 'qb', { latitude: 59.91, longitude: 10.75 });
  const artist = async (name: string) => (await prisma.artist.create({ data: { name: P + name, ...at(start) } })).id;
  const [fav, one, two] = [await artist('fav'), await artist('one'), await artist('two')];

  const makeUser = async (name: string, rules?: Partial<NewsRules>) => {
    const { id } = await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', ...at(start) } });
    for (const [artistId, playcount] of [[fav, 10], [one, 500], [two, 5]]) {
      await prisma.userArtist.create({ data: { userId: id, artistId, playcount, favorite: artistId === fav, ...at(start) } });
    }
    await prisma.userActiveCountry.createMany({ data: [near, far].map(({ countryId }) => ({ userId: id, countryId, createdAt: start })) });
    if (rules) await changeNewsRules(id, { ...DEFAULT_NEWS_RULES, ...rules });
    return id;
  };
  const all = await makeUser('all');
  const onlyFav = await makeUser('onlyfav', { others: 'none' });
  const byCountry = await makeUser('country', { others: 'some', countries: ['qb'] });
  const byKm = await makeUser('km', { others: 'some', km: 500 });
  await prisma.userSetting.create({ data: { userId: byKm, key: 'HOME_CITY', value: JSON.stringify({ name: 'Lisbon, Portugal', lat: 38.72, lon: -9.14 }), valueType: 'json', ...at(start) } });
  const off = await makeUser('off', { bell: false });

  let n = 0;
  const concert = async (artists: number[], where: typeof near, added: number, more: { delistedAt?: number; dateStart?: number } = {}) => {
    n += 1;
    const day = more.dateStart ?? (Math.floor(now / DAY) + 30 + n) * DAY;
    const c = await prisma.concert.create({
      data: {
        eventName: `${P}show ${n}`, eventUrl: `https://example.org/${P}${n}`, dateStart: day, dateEnd: day, venue: 'Hall', performers: '[]', ticketLinks: '[]',
        ...where, ...more, ...at(added),
        artists: { create: artists.map((artistId, i) => ({ artistId, isPrimary: i === 0, ...at(added) })) },
      },
    });
    return c.id;
  };
  /** The messages a user has, newest first, as the concerts they are about. */
  const told = async (userId: number) => {
    const rows = await prisma.notification.findMany({ where: { userId, type: 'NEW_CONCERTS' }, orderBy: { id: 'desc' } });
    return rows.map((r) => (r.concertId ? [r.concertId] : (JSON.parse(r.concertIds!) as number[])));
  };
  const crawlEnds = tellUsers;

  console.log('a crawl brings four concerts');
  const t1 = now - 10 * DAY;
  const favFar = await concert([fav], far, t1);
  const oneNear = await concert([one], near, t1);
  const twoFar = await concert([two], far, t1);
  const supported = await concert([one, fav], near, t1);
  await concert([one], near, t1, { dateStart: (Math.floor(now / DAY) - 3) * DAY }); // over
  await concert([one], near, t1, { delistedAt: t1 }); // gone from the source again
  await crawlEnds(t1 + 3600);
  eq(await told(all), [[favFar, oneNear, twoFar, supported]], 'by default all of them, in one message');
  eq(await told(onlyFav), [[favFar, supported]], 'only favorites: also where one plays in support');
  eq(await told(byCountry), [[favFar, twoFar, supported]], 'favorites everywhere, the others in the chosen country');
  eq(await told(byKm), [[favFar, oneNear, supported]], 'favorites everywhere, the others close to home');
  eq(await told(off), [], 'nobody who has the bell off');
  const message = async (userId: number) => (await prisma.notification.findFirst({ where: { userId }, orderBy: { id: 'desc' } }))?.message.replaceAll(P, '');
  eq(await message(all), '4 new concerts. Favorites: fav (2). Also: one and two.', 'and it says whose');

  console.log('each concert once');
  await crawlEnds(t1 + 7200);
  eq((await told(all)).length, 1, 'nothing new: no message');
  const t2 = now - 8 * DAY;
  const single = await concert([two], near, t2);
  // Not tellUsers(): it runs once at a time in a process, and this is about several pods
  await Promise.all([1, 2, 3].map(() => tellEverybody(t2 + 3600, '[t]')));
  eq((await told(all)).slice(0, -1), [[single]], 'one message, however many pods are at it at the same moment');
  eq(await message(all), `New concert: two, near, ${await day(single)}.`, 'about one concert: which one');
  eq((await told(onlyFav)).length, 1, 'not for those it does not fit');
  await changeNewsRules(onlyFav, DEFAULT_NEWS_RULES);
  await crawlEnds(t2 + 7200);
  eq((await told(onlyFav)).length, 1, 'other conditions later do not bring it up');

  console.log('what is still being written');
  const t3 = now - 6 * DAY;
  const fresh = await concert([two], near, t3 + 3600 - 5);
  await crawlEnds(t3 + 3600);
  eq((await told(all)).length, 2, 'a concert of a moment ago waits');
  await crawlEnds(t3 + 7200);
  eq((await told(all))[0], [fresh], 'for the next time, and is not lost');

  console.log('a favorite joins a bill');
  const t4 = now - 5 * DAY;
  await changeNewsRules(onlyFav, { ...DEFAULT_NEWS_RULES, others: 'none' });
  await prisma.artistConcert.create({ data: { concertId: twoFar, artistId: fav, isPrimary: false, ...at(t4) } });
  await crawlEnds(t4 + 3600);
  eq((await told(onlyFav))[0], [twoFar], 'told, though the concert is an old one');
  eq((await told(all))[0], [twoFar], 'also to those who knew the concert: the favorite is the news');
  await crawlEnds(t4 + 7200);
  eq((await told(all)).length, 4, 'once');

  console.log('concerts the user has decided about');
  const t5 = now - 4 * DAY;
  const marked = await concert([one], near, t5);
  await prisma.userConcert.create({ data: { userId: all, concertId: marked, status: 'GOING', ...at(t5 + 60) } });
  await crawlEnds(t5 + 3600);
  eq([(await told(all)).length, (await told(byKm))[0]], [4, [marked]], 'one they marked already is no news to them');

  console.log('the bell off and on');
  const t6 = now - 3 * DAY;
  await concert([fav], near, t6);
  await crawlEnds(t6 + 3600);
  await changeNewsRules(off, DEFAULT_NEWS_RULES);
  await crawlEnds(now + 3600);
  eq(await told(off), [], 'what came while it was off is not made up for');
  const later = await concert([one], near, now + 7200);
  await crawlEnds(now + 10_800);
  eq(await told(off), [[later]], 'what comes from then on is told');
  const during = await concert([one], near, now + 14_400);
  await changeNewsRules(off, { ...DEFAULT_NEWS_RULES, bell: false });
  await changeNewsRules(off, DEFAULT_NEWS_RULES);
  await crawlEnds(now + 18_000);
  eq((await told(off))[0], [during], 'off and on again within a crawl loses nothing of it');

  console.log('the list behind a message');
  const first = await prisma.notification.findFirstOrThrow({ where: { userId: all, concertIds: { not: null } } });
  eq((await getDigest(all, first.id))?.concertIds, [favFar, oneNear, twoFar, supported], 'the concerts it was about');
  await prisma.artistConcert.deleteMany({ where: { concertId: oneNear } });
  await prisma.concert.delete({ where: { id: oneNear } });
  await prisma.concertAlias.create({ data: { oldId: oneNear, concertId: supported, createdAt: now } });
  eq((await getDigest(all, first.id))?.concertIds, [favFar, supported, twoFar], 'one merged into another since is that one, once');
  eq(await getDigest(byKm, first.id), null, "nobody else's");
  const other = await prisma.notification.findFirstOrThrow({ where: { userId: all, concertIds: null } });
  eq([await getDigest(all, other.id), await getDigest(all, 0)], [null, null], 'not of a message about one concert, or one that is not there');

  console.log('the settings');
  eq(await getNewsRules(byKm), { ...DEFAULT_NEWS_RULES, others: 'some', km: 500 }, 'the conditions come back as they were set');
  await concert([one], far, now);
  const s = await getNewsSettings(byKm);
  eq([s.homeCity, s.countries.map((c) => c.code), s.hasFavorites], ['Lisbon, Portugal', ['qb', 'qa'], true], 'the home city, the countries to choose from, a favorite');
  eq(s.total - s.fits, 1, 'and how many concerts fit: all but the one that is far and has no favorite');
  await prisma.userSetting.updateMany({ where: { userId: byKm, key: 'NEWS_RULES' }, data: { value: '{broken' } });
  eq(await getNewsRules(byKm), DEFAULT_NEWS_RULES, 'what cannot be read is the default');
  await prisma.userActiveCountry.deleteMany({ where: { userId: byCountry } });
  eq((await getNewsSettings(byCountry)).countries.map((c) => c.code), ['qb', 'qa'], 'without countries of their own: those of the list');
}

async function day(id: number) {
  const { dateStart } = await prisma.concert.findUniqueOrThrow({ where: { id } });
  return new Date(dateStart * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace('Sept', 'Sep');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
