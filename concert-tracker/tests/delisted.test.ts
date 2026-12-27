/**
 * Integration test for lib/delisted.ts (#92): which concerts count as gone from the
 * source after a series of crawls, and what POST /api/ingest keeps for it. Needs a
 * test database (tools/test-db.sh):
 *   npx tsx tests/delisted.test.ts
 */
import './require-test-db';
import { prisma } from '@/lib/prisma';
import { checkDelisted, updateDelisted } from '@/lib/delisted';
import { POST } from '@/app/api/ingest/route';

const P = '__test_delisted_';
const H = 3600;
const NOW = Math.floor(Date.UTC(2027, 0, 10, 12) / 1000);
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

const DAYS = { a: '2027-02-01', b: '2027-02-10', c: '2027-03-01', d: '2027-06-01' } as const;
type Key = keyof typeof DAYS;
const unix = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
const ids = {} as Record<Key, number>;
let countryId = 0;
let normalizedId = 0;
let mappingId = 0;
let userIds: number[] = [];

interface Page { first: string; listings: number | null; status?: 'DONE' | 'PARTIAL' | 'ERROR' }
const sawThem = (seen: Key[], hoursAgo: number) => prisma.concertSource.updateMany({
  where: { concertId: { in: seen.map((k) => ids[k]) } }, data: { listedAt: NOW - hoursAgo * H },
});
/** Another crawl of the test country: these pages, `hoursAgo`, with these concerts still listed. */
async function crawl(name: string, hoursAgo: number, pages: Page[], seen: Key[]) {
  await sawThem(seen, hoursAgo);
  await prisma.ingestBatch.createMany({
    data: pages.map((p, i) => ({
      batchId: `${P}${name}-zz-p${i + 1}`, status: p.status ?? 'DONE', payload: '', listings: p.listings,
      firstDay: unix(p.first), createdAt: NOW - hoursAgo * H,
    })),
  });
}
const run = async (hoursLater = 0) => (await updateDelisted(NOW + hoursLater * H)).find((r) => r.country === 'zz');
const marked = async () => {
  const rows = await prisma.concert.findMany({ where: { id: { in: Object.values(ids) }, delistedAt: { not: null } }, select: { id: true } });
  const gone = new Set(rows.map((r) => r.id));
  return (Object.keys(ids) as Key[]).filter((k) => gone.has(ids[k])).join('');
};

async function cleanup() {
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
  await prisma.jobRun.deleteMany({});
  await prisma.userConcert.deleteMany({ where: { user: { username: { startsWith: P } } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } }); // notifications cascade
  await prisma.concert.deleteMany({ where: { eventUrl: { contains: P } } }); // sources cascade
  await prisma.artist.deleteMany({ where: { name: { in: ['X', 'T', 'both', 'alone', 'listing', 'page'] } } });
  if (mappingId) await prisma.cityMapping.delete({ where: { id: mappingId } });
  if (normalizedId) await prisma.cityNormalized.delete({ where: { id: normalizedId } });
  if (countryId) await prisma.country.delete({ where: { id: countryId } });
}

async function main() {
  const stamp = { createdAt: NOW, updatedAt: NOW };
  countryId = (await prisma.country.create({ data: { name: `${P}land`, code: 'zz', ...stamp } })).id;
  normalizedId = (await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamp } })).id;
  mappingId = (await prisma.cityMapping.create({
    data: { originalCity: `${P}city`, cityNormalizedId: normalizedId, countryId, source: 'manual', ...stamp },
  })).id;
  const concert = async (name: string, number: number, day: string, performers = ['X']) => {
    const url = `https://en.concerts-metal.com/concert_-_${P}${name}-${number}.html`;
    return (await prisma.concert.create({
      data: {
        eventName: P + name, eventUrl: url, dateStart: unix(day), dateEnd: unix(day), venue: 'Hall',
        cityMappingId: mappingId, countryId, performers: JSON.stringify(performers), ticketLinks: '[]', ...stamp,
        sources: { create: { sourceId: `cm:${number}`, eventUrl: url, lastSeenAt: NOW - 96 * H } },
      },
    })).id;
  };
  for (const [i, k] of (Object.keys(DAYS) as Key[]).entries()) ids[k] = await concert(k, 941000 + i, DAYS[k]);
  const whole = [{ first: DAYS.a, listings: 25 }, { first: DAYS.c, listings: 3 }];
  for (const [i, status] of (['GOING', 'NONE'] as const).entries()) {
    const u = await prisma.user.create({ data: { username: `${P}user${i}`, hashedPassword: 'x', ...stamp } });
    userIds.push(u.id);
    await prisma.userConcert.create({ data: { userId: u.id, concertId: ids.b, status, notes: 'seats', ...stamp } });
  }
  const told = () => prisma.notification.findMany({ where: { userId: { in: userIds } }, orderBy: { id: 'asc' } });
  // Saved trips with it (#220): with a mark and without one, one that is over, and one whose user doesn't want to know
  const travellers: number[] = [];
  const trip = (userId: number, name: string, out: number, more: object = {}) =>
    prisma.trip.create({ data: { userId, name, dayOut: unix(DAYS.b) + out * 24 * H, dayBack: unix(DAYS.b) + (out + 3) * 24 * H, ...stamp, ...more, concerts: { create: { concertId: ids.b, must: false, knownDay: unix(DAYS.b), knownCityId: mappingId } } } });
  for (const [i, status] of ([null, 'GOING', 'GOING'] as const).entries()) {
    const u = await prisma.user.create({ data: { username: `${P}traveller${i}`, hashedPassword: 'x', ...stamp } });
    travellers.push(u.id);
    if (status) await prisma.userConcert.create({ data: { userId: u.id, concertId: ids.b, status, ...stamp } });
  }
  const later = await trip(travellers[0], 'Later', -1);
  await trip(travellers[0], 'Sooner', -2);
  await trip(travellers[0], 'Over', -60);
  await trip(travellers[0], 'Deleted', -1, { deletedAt: NOW });
  await trip(travellers[1], 'Quiet', -1, { remindGone: false });
  const theirs = async () => (await prisma.notification.findMany({ where: { userId: { in: travellers } }, orderBy: [{ userId: 'asc' }, { id: 'asc' }] })).map((n) => ({ ...n, who: travellers.indexOf(n.userId) }));

  console.log('— three crawls in a row —');
  await crawl('r1', 48, whole, ['a', 'b', 'c', 'd']);
  await crawl('r2', 36, whole, ['a', 'c', 'd']);
  await crawl('r3', 24, whole, ['a', 'c', 'd']);
  await run();
  check(await marked() === '', 'two misses are not enough');
  await run();
  check(await marked() === '', 'nor is checking the same crawls twice');
  await crawl('r4', 12, whole, ['a', 'c', 'd']);
  let r = await run();
  check(await marked() === 'b' && r?.gone.length === 1 && r.upcoming === 4 && r.until === Infinity, 'the third marks it, and only it');
  await run();
  let news = await told();
  check(news.length === 1 && news[0].userId === userIds[0] && news[0].type === 'CONCERT_GONE' && news[0].concertId === ids.b,
    'who saved it is told, once; who only has a note on it is not');
  check(news[0]?.message.startsWith(`No longer listed: ${P}b, ${P}city, 10 Feb 2027.`), 'with the concert, the city and the day');
  let trips = await theirs();
  check(trips.map((n) => n.who).join() === '0,1,2', 'one message each: who has it in trips only, with a trip that keeps quiet, with the mark only');
  check(trips[0]?.message.includes('It is in your trips “Sooner” and “Later”.') && trips[0].tripId !== null && trips[0].concertId === ids.b, 'it names the trips to come and leads to the first');
  check(trips.slice(1).every((n) => n.tripId === null && !n.message.includes('trip ')), 'the others are told as ever');

  console.log('— crawls that did not get to the end —');
  // Full pages only, the last one starting on c's day: nothing from that day on was looked at
  const cut = [{ first: DAYS.a, listings: 25 }, { first: DAYS.c, listings: 25 }];
  await crawl('r5', 0, cut, ['a']);
  await crawl('r6', -12, cut, ['a']);
  await crawl('r7', -24, cut, ['a']);
  // A concert on a day they looked at has two more listings, one of which says a day behind the limit
  const second = (sourceId: string, day: string) => ({ sourceId, concertId: ids.a, eventUrl: `https://en.concerts-metal.com/${P}-${sourceId.slice(3)}.html`, lastSeenAt: NOW - H, said: JSON.stringify({ date_start: day, city: `${P}city`, country: `${P}land`, performers: ['X'] }) });
  await prisma.concertSource.createMany({ data: [second('cm:941021', DAYS.a), second('cm:941022', DAYS.d)] });
  r = await run(25);
  const goneListings = await prisma.concertSource.findMany({ where: { concertId: ids.a, goneAt: { not: null } } });
  check(goneListings.map((x) => x.sourceId).join() === 'cm:941021', 'of its listings one that says a day behind the limit is not gone (#345)');
  await prisma.concertSource.deleteMany({ where: { sourceId: { in: ['cm:941021', 'cm:941022'] } } });
  check(await marked() === 'b' && r?.until === unix(DAYS.c), 'do not judge what lies behind the page limit');
  // Page 2 arrived but was not ingested: what was on it is not known
  const failedPage: Page[] = [{ first: DAYS.a, listings: 25 }, { first: DAYS.c, listings: 3, status: 'ERROR' }];
  for (const [i, h] of [-26, -38, -50].entries()) await crawl(`e${i}`, h, failedPage, ['a']);
  await run(51);
  check(await marked() === 'b', 'nor what was on a page that failed');
  // Page 2 held a listing without a number: it may have been any of them
  for (const [i, h] of [-27, -39, -51].entries()) await crawl(`n${i}`, h, [whole[0], { first: DAYS.c, listings: null }], ['a']);
  await run(52);
  check(await marked() === 'b', 'nor what was on a page with a listing nobody can identify');

  console.log('— back again —');
  await crawl('r8', -60, whole, ['a', 'b', 'c', 'd']);
  const moved = unix(DAYS.b) + 24 * H;
  await prisma.concert.update({ where: { id: ids.b }, data: { eventName: '', performers: '["Ann", "Bob"]', dateStart: moved, dateEnd: moved } });
  r = await run(61);
  check(await marked() === '' && r?.back.length === 1, 'a listing that returns clears the mark');
  news = await told();
  check(news.length === 2 && news[1].type === 'CONCERT_BACK', 'and who saved it is told');
  check(news[1]?.message.startsWith(`Listed again: Ann · Bob, ${P}city, `), 'by its artists when the event has no name');
  trips = await theirs();
  check(trips.filter((n) => n.who === 0).length === 2 && trips[1].message.includes('11 Feb 2027. It is in your trips “Sooner” and “Later”.'), 'and who has it in a trip, with its new day');
  const known = await prisma.tripConcert.findFirstOrThrow({ where: { tripId: later.id } });
  check(known.knownDay === moved, 'so that isn’t told again as a concert that was moved (trip-reminders.test.ts)');
  await prisma.concert.update({ where: { id: ids.b }, data: { eventName: `${P}b`, dateStart: unix(DAYS.b), dateEnd: unix(DAYS.b) } });

  console.log('— listed under another number —');
  await prisma.concert.update({ where: { id: ids.b }, data: { performers: '["Other", "x "]' } });
  const twin = await concert('twin', 941010, DAYS.b, ['X', 'Y']);
  const away = await concert('elsewhere', 941011, DAYS.c, ['Z']);
  const seeBoth = (h: number) => prisma.concertSource.updateMany({ where: { concertId: { in: [twin, away] } }, data: { listedAt: NOW - h * H } });
  for (const [i, h] of [-72, -84, -96].entries()) {
    await crawl(`t${i}`, h, [{ ...whole[0], status: 'PARTIAL' }, whole[1]], ['a', 'd']);
    await seeBoth(h);
  }
  r = await run(97);
  check(await marked() === 'c', 'the same artist, day and city: on; another artist there that day changes nothing');
  check(r?.relisted.length === 1 && r.relisted[0].endsWith(`→ ${twin}`), 'and it is reported');
  await prisma.concert.update({ where: { id: ids.c }, data: { performers: '["Z"]' } });
  await prisma.userConcert.create({ data: { userId: userIds[1], concertId: ids.c, status: 'INTERESTED', ...stamp } });
  r = await run(97);
  check(await marked() === '' && r?.back.length === 1 && r.back[0].endsWith(`→ ${away}`), 'a marked one that is posted again loses the mark');
  news = (await told()).filter((n) => n.userId === userIds[1]);
  check(news.length === 1 && news[0].type === 'CONCERT_BACK' && news[0].concertId === away && news[0].message.includes(`${P}elsewhere`),
    'and who saved it is sent to the new listing, not the old one');

  console.log('— each source by itself (#345) —');
  const goneOf = async (concertId: number) => (await prisma.concertSource.findMany({ where: { concertId }, orderBy: { sourceId: 'asc' } })).map((x) => x.goneAt !== null).join();
  const [searched, two] = [await concert('searched', 941012, DAYS.a, ['S']), await concert('two', 941013, DAYS.a, ['T'])];
  await prisma.concertSource.update({ where: { sourceId: 'cm:941012' }, data: { sourceId: 'web:1:1' } });
  await prisma.concertSource.create({ data: { sourceId: 'cm:941014', concertId: two, eventUrl: `https://en.concerts-metal.com/${P}two-941014.html`, lastSeenAt: NOW + 97 * H } });
  await run(97);
  const unmarked = async (id: number) => (await prisma.concert.findUniqueOrThrow({ where: { id } })).delistedAt === null;
  check(await unmarked(searched) && await unmarked(two), 'a concert the crawl has never had is not missing, nor one with a listing that is there');
  check(await goneOf(searched) === 'false' && await goneOf(two) === 'true,false', 'of two listings the one that is gone says so');
  await prisma.concertSource.update({ where: { sourceId: 'cm:941013' }, data: { listedAt: NOW + 98 * H } });
  await run(99);
  check(await goneOf(two) === 'false,false', 'and no more when it is seen again');
  await prisma.concert.deleteMany({ where: { id: { in: [searched, two] } } });

  console.log('— a concert is gone when all of its sources are (#349) —');
  const T = NOW + 99 * H;
  const web = (n: number) => `web:1:2027-01-0${n}`;
  /** One that a listing has, or a search, or both; the listing was last seen before the last three crawls. */
  const from = async (name: string, number: number, web?: string) => {
    const id = await concert(name, number, DAYS.a, [name]);
    if (web) await prisma.concertSource.create({ data: { sourceId: web, concertId: id, eventUrl: `https://${name}.example/`, lastSeenAt: T - 24 * H } });
    return id;
  };
  const [both, alone] = [await from('both', 941015, web(1)), await from('alone', 941016, web(2))];
  await prisma.concertSource.delete({ where: { sourceId: 'cm:941016' } });
  await prisma.userConcert.create({ data: { userId: userIds[0], concertId: both, status: 'GOING', ...stamp } });
  const before = (await told()).length;
  const toldNow = async () => (await told()).slice(before).map((n) => n.type).join();
  const checkAt = async (time: number, gone: Record<string, number | null> = {}) => {
    for (const [sourceId, goneAt] of Object.entries(gone)) await prisma.concertSource.update({ where: { sourceId }, data: { goneAt } });
    await updateDelisted(time);
    return `${await unmarked(both)} ${await unmarked(alone)}`;
  };
  check(await checkAt(T) === 'true true' && await goneOf(both) === 'true,false' && await toldNow() === '', 'the crawl misses it, a page of the band has it: it is on, and nobody is told');
  check(await checkAt(T + 60, { [web(1)]: T + 60, [web(2)]: T + 60 }) === 'false false' && await toldNow() === 'CONCERT_GONE', 'the pages have dropped it, too, and one that only they had: gone, and who is going is told');
  check(await checkAt(T + 120, { [web(1)]: null, [web(2)]: null }) === 'true true' && await toldNow() === 'CONCERT_GONE,CONCERT_BACK', 'a page has it again: back');
  check(await checkAt(T + 16 * 24 * H) === 'false true', 'nobody has looked at the pages for two weeks: they don’t keep what the crawl misses, and end nothing by themselves');
  await prisma.userConcert.deleteMany({ where: { concertId: both } });
  await prisma.concert.deleteMany({ where: { id: { in: [both, alone] } } });

  console.log('— without a crawl —');
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
  const off = [await from('listing', 941017), await from('page', 941018, web(3))];
  await prisma.concertSource.delete({ where: { sourceId: 'cm:941018' } });
  await prisma.concertSource.update({ where: { sourceId: web(3) }, data: { goneAt: T } });
  await run(100);
  check(await unmarked(off[0]) && !(await unmarked(off[1])), 'no listing vanishes, but what a page has dropped does');
  await prisma.concert.deleteMany({ where: { id: { in: off } } });

  console.log('— too many at once —');
  const many: number[] = [];
  for (let i = 0; i < 11; i++) many.push(await concert(`many${i}`, 941020 + i, DAYS.d, [`M${i}`]));
  await prisma.concertSource.updateMany({ where: { concertId: { in: many } }, data: { listedAt: NOW + 100 * H } });
  for (const [i, h] of [-108, -120, -132].entries()) { await crawl(`m${i}`, h, whole, ['a', 'b', 'c', 'd']); await seeBoth(h); }
  const manyMarked = () => prisma.concert.count({ where: { id: { in: many }, delistedAt: { not: null } } });
  r = await run(133);
  check(r?.held === 11 && r.gone.length === 0 && await manyMarked() === 0, 'nothing is marked');
  await checkDelisted(NOW + 133 * H);
  const noted = () => prisma.jobRun.findFirst({ where: { job: 'delisted', outcome: 'DONE' } });
  for (let i = 0; i < 500 && !(await noted()); i++) await new Promise((r) => setTimeout(r, 10)); // written after its caller went on
  check(!!(await noted())?.error?.includes('zz: 11 of '), 'and the row of the run says so (lib/jobRuns.ts)');
  r = await run(100 + 14 * 24 + 1);
  check(r?.held === 0 && r.gone.length === 11 && await manyMarked() === 11, 'two weeks later they are gone');

  console.log('— POST /api/ingest —');
  process.env.INGEST_TOKEN = 'test-token';
  process.env.INGEST_WORKER_ENABLED = 'false';
  const post = (batchId: string, concerts: unknown[]) => POST(new Request('http://localhost/api/ingest', {
    method: 'POST',
    headers: { authorization: 'Bearer test-token' },
    body: JSON.stringify({ batchId, concerts }),
  }));
  const url = 'https://en.concerts-metal.com/concert_-_X-941000.html';
  const res = await post(`${P}post-zz-p1`, [{ event_url: url, date_start: DAYS.b }, { event_url: url, date_start: DAYS.a }, { event_url: url }]);
  const row = await prisma.ingestBatch.findUnique({ where: { batchId: `${P}post-zz-p1` } });
  check(res.status === 202 && row?.listings === 3 && row.firstDay === unix(DAYS.a), 'keeps how many listings the page had and its first day');
  const odd = await post(`${P}post-zz-p2`, [{ event_url: null, date_start: '0207-05-20' }]);
  const oddRow = await prisma.ingestBatch.findUnique({ where: { batchId: `${P}post-zz-p2` } });
  check(odd.status === 202 && oddRow?.received === 1 && oddRow.listings === null && oddRow.firstDay === null, 'a year far out of range or a missing address does not cost the page');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
