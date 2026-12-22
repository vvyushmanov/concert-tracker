/**
 * Integration test for "new since the last visit" (#40): the story from the issue.
 *
 * Against a test database (tools/test-db.sh):
 *   npx tsx tests/visits.test.ts
 *
 * A crawl adds concerts between two visits; the next visit shows exactly those,
 * a reload keeps them, and the visit after shows none.
 */
import './require-test-db';
import { prisma } from '@/lib/prisma';
import { getRelevantConcerts } from '@/lib/concerts';
import { getNews } from '@/lib/news';
import { getVisit, markSeen, recordPageLoad } from '@/lib/visits';

const P = '__test_visits_';
const HOUR = 3600;
const DAY = 24 * HOUR;
const now = Math.floor(Date.now() / 1000);
const start = now - 20 * DAY;

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function cleanup() {
  await prisma.artistConcert.deleteMany({ where: { concert: { eventName: { startsWith: P } } } });
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // follows and countries go with the user
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
}

async function main() {
  await cleanup();
  const at = (t: number) => ({ createdAt: t, updatedAt: t });
  const place = async (name: string, code: string) => {
    const country = await prisma.country.create({ data: { name: P + name, code, active: true, ...at(start) } });
    const normalized = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...at(start) } });
    const city = await prisma.cityMapping.create({
      data: { originalCity: P + name, countryId: country.id, cityNormalizedId: normalized.id, source: 'manual', ...at(start) },
    });
    return { countryId: country.id, cityMappingId: city.id };
  };
  const [home, abroad] = [await place('home', 'vtz1'), await place('abroad', 'vtz2')];
  const artist = async (name: string) => (await prisma.artist.create({ data: { name: P + name, ...at(start) } })).id;
  const [ashen, vow, later] = [await artist('ashen'), await artist('vow'), await artist('later')];
  const user = (await prisma.user.create({ data: { username: P + 'user', hashedPassword: 'x', ...at(start) } })).id;
  const follow = (artistId: number, t: number) => prisma.userArtist.create({ data: { userId: user, artistId, playcount: 1, ...at(t) } });
  const watch = (countryId: number, t: number) => prisma.userActiveCountry.create({ data: { userId: user, countryId, createdAt: t } });
  await follow(ashen, start);
  await follow(vow, start);
  await watch(home.countryId, start);

  let n = 0;
  const add = async (tour: string, artistId: number, createdAt: number, over: { where?: typeof home; dateStart?: number } = {}) => {
    const dateStart = over.dateStart ?? now + 30 * DAY;
    await prisma.concert.create({
      data: {
        eventName: P + tour, eventUrl: `https://test.local/${P}${++n}`, venue: `${tour} ${n}`, dateStart, dateEnd: dateStart,
        performers: '[]', ticketLinks: '[]', ...(over.where ?? home), ...at(createdAt),
        artists: { create: { artistId, isPrimary: true, ...at(createdAt) } },
      },
    });
  };
  /** What the page would mark at `t`, as "tour name: kind". */
  const news = async (t: number) => {
    const visit = await getVisit(user, t);
    const { concerts } = await getRelevantConcerts(user);
    const marks = await getNews(user, concerts, visit.seenUntil);
    return concerts.filter((c) => marks.has(c.id)).map((c) => `${c.eventName.slice(P.length)}: ${marks.get(c.id)}`).sort();
  };

  await add('known', ashen, start + HOUR);
  await add('ended', vow, start + HOUR, { dateStart: now - 5 * DAY });
  await add('long ago', vow, start + HOUR, { dateStart: start - 400 * DAY });
  await add('joined', later, start + HOUR);

  const visit1 = start + DAY;
  eq([(await getVisit(user, visit1)).first, await news(visit1)], [true, []], 'the first visit: nothing is new');
  await getVisit(user, visit1 + DAY);
  eq((await getVisit(user, visit1 + DAY)).first, true, 'a render alone is no visit');
  await recordPageLoad(user, visit1);

  // A crawl.
  const crawl = visit1 + DAY;
  await add('known', ashen, crawl);
  await add('fresh', vow, crawl);
  await add('fresh', vow, crawl + 1);
  await add('ended', vow, crawl);
  await add('long ago', vow, crawl);
  const joined = await prisma.concert.findFirstOrThrow({ where: { eventName: P + 'joined' } });
  await prisma.artistConcert.create({ data: { concertId: joined.id, artistId: vow, ...at(crawl) } });
  await add('elsewhere', ashen, crawl, { where: abroad });
  await add('followed later', later, crawl);
  await follow(later, crawl + HOUR);

  const visit2 = visit1 + 2 * DAY;
  const expected = ['ended: date', 'fresh: tour', 'fresh: tour', 'joined: tour', 'known: date', 'long ago: tour'];
  eq(await news(visit2), expected, 'the next visit: exactly what the crawl added');
  await recordPageLoad(user, visit2);
  eq(await news(visit2 + 10 * 60), expected, 'a reload keeps the markers');
  await recordPageLoad(user, visit2 + 10 * 60);
  await Promise.all([1, 2, 3].map((i) => recordPageLoad(user, visit2 + 20 * 60 + i)));
  eq(await news(visit2 + 30 * 60), expected, 'and so do three tabs at once');
  eq(await news(visit2 + DAY), [], 'the visit after: none of them is new');

  await watch(abroad.countryId, visit2 + 2 * HOUR);
  eq(await news(visit2 + 30 * 60), expected, 'turning a country on makes no news of what was there');

  await add('last', ashen, visit2 + 25 * 60);
  eq(await news(visit2 + 30 * 60), [...expected, 'last: tour'].sort(), 'added during the visit: new on the next load');
  await markSeen(user, visit2 + 30 * 60);
  eq(await news(visit2 + 31 * 60), [], '"Mark all as seen" leaves nothing new');
  await markSeen(user, visit1);
  eq(await news(visit2 + 31 * 60), [], 'an older tab cannot bring it back');
  await add('after', ashen, visit2 + 2 * HOUR);
  eq(await news(visit2 + DAY), ['after: tour'], 'what comes later is new again');

  const other = (await prisma.user.create({ data: { username: P + 'other', hashedPassword: 'x', ...at(start) } })).id;
  eq((await getVisit(other, visit2)).first, true, 'visits are per user');
}

main()
  .catch((e) => {
    failed++;
    console.error('💥 Test threw:', e);
  })
  .finally(async () => {
    await cleanup().catch((e) => console.error('cleanup error', e));
    await prisma.$disconnect();
    console.log(`\n${failed === 0 ? '✅ PASS' : '❌ FAIL'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
