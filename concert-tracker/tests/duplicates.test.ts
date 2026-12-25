/**
 * Integration test for lib/duplicates.ts (#89, #135, #162): which stored concerts are one show, what is
 * left of them, when nothing is merged, and that the next crawl brings none
 * of them back. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/duplicates.test.ts
 */
import './require-test-db';
import type { ConcertStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

process.env.INGEST_WORKER_ENABLED = 'false'; // the test drains the queue itself

const P = '__test_dup_';
const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);
const TODAY = Math.floor(NOW / DAY) * DAY;
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};
const same = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  check(g === w, g === w ? m : `${m}\n     got  ${g}\n     want ${w}`);
};

const stamp = { createdAt: NOW, updatedAt: NOW };
type Named = { id: number; name: string };
let city = { id: 0, countryId: 0 };
let [countryName, countryCode] = ['', ''];
let [head, support, guest, stranger]: Named[] = [];
let [anna, ben, cleo]: number[] = [];

let days = 100;
/** A day of its own for every show. */
const day = () => TODAY + days++ * DAY;
const url = (number: number) => `https://en.concerts-metal.com/concert_-_${P}${number}-${number}.html`;

type Fields = Partial<Prisma.ConcertUncheckedCreateInput> & { linked?: Named[]; listed?: number | null; sourceId?: string; said?: string };
/** A stored concert with its one listing → its id. */
async function stored(start: number, number: number, venue: string, lineup = [head], { linked = lineup, listed = null, sourceId = `cm:${number}`, said, ...fields }: Fields = {}) {
  const eventUrl = fields.eventUrl ?? url(number);
  const { id } = await prisma.concert.create({
    data: {
      eventName: `${P}${number}`, dateStart: start, dateEnd: start, venue, cityMappingId: city.id, countryId: city.countryId,
      performers: JSON.stringify(lineup.map((a) => a.name)), ticketLinks: '[]', createdAt: NOW - 9 * DAY, updatedAt: NOW - 9 * DAY, ...fields, eventUrl,
      sources: { create: { sourceId, eventUrl, said, leads: true, lastSeenAt: NOW, listedAt: listed } },
    },
  });
  for (const [i, artist] of linked.entries()) await prisma.artistConcert.create({ data: { artistId: artist.id, concertId: id, isPrimary: i === 0, ...stamp } });
  return id;
}
/** The same as a search has found it for one artist (#345). */
const dayKey = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);
const foundRow = (artist: Named, start: number, says: Record<string, unknown> = {}) => ({
  eventUrl: `https://band.example/${P}tour`, sourceId: `web:${artist.id}:${dayKey(start)}`,
  said: JSON.stringify({ event_name: null, date_start: dayKey(start), date_end: null, venue: 'Hall', city: `${P}City`, country: countryName, postal_code: null, performers: [artist.name], image_url: null, organizer: null, organizer_url: null, ticket_links: null, ...says }),
});
const mark = (userId: number, concertId: number, status: ConcertStatus, notes: string | null = null, isPrivate = false, at = NOW - DAY) =>
  prisma.userConcert.create({ data: { userId, concertId, status, notes, isPrivate, createdAt: at, updatedAt: at } });
const playlist = (userId: number, concertId: number, spotifyId: string) =>
  prisma.concertPlaylist.create({ data: { userId, concertId, spotifyId, everybody: false, createdAt: 0, updatedAt: 0 } });
/** `musts`: by concert, whether it is one. */
const trip = (userId: number, name: string, musts: [number, boolean][]) =>
  prisma.trip.create({ data: { userId, name, dayOut: 0, dayBack: DAY, ...stamp, concerts: { create: musts.map(([concertId, must]) => ({ concertId, must })) } } });

const concerts = (start: number) => prisma.concert.findMany({ where: { dateStart: start }, orderBy: { id: 'asc' } });
const links = async (concertId: number) =>
  (await prisma.artistConcert.findMany({ where: { concertId }, include: { artist: true }, orderBy: { artistId: 'asc' } }))
    .map((l) => l.artist.name.slice(P.length) + (l.isPrimary ? '*' : '')).join(' ');
const alias = async (oldId: number) => (await prisma.concertAlias.findUnique({ where: { oldId } }))?.concertId;
const marks = async (concertIds: number[]) => new Map((await prisma.userConcert.findMany({ where: { concertId: { in: concertIds } } })).map((r) => [r.userId, r]));
/** All rows a merge may touch. */
const everything = async () => JSON.stringify([
  await prisma.concert.findMany({ orderBy: { id: 'asc' } }),
  await prisma.concertSource.findMany({ orderBy: { sourceId: 'asc' } }),
  await prisma.concertAlias.findMany({ orderBy: { oldId: 'asc' } }),
  await prisma.artistConcert.findMany({ orderBy: { id: 'asc' } }),
  await prisma.userConcert.findMany({ orderBy: { id: 'asc' } }),
  await prisma.concertPlaylist.findMany({ orderBy: [{ userId: 'asc' }, { concertId: 'asc' }] }),
  await prisma.tripConcert.findMany({ orderBy: [{ tripId: 'asc' }, { concertId: 'asc' }] }),
  await prisma.tripTold.findMany({ orderBy: [{ tripId: 'asc' }, { what: 'asc' }] }),
]);

/** Run the job → how it ended, and what it logged. */
async function run(shown?: number[][]) {
  const real = { log: console.log, warn: console.warn, error: console.error };
  const lines: string[] = [];
  for (const kind of ['log', 'warn', 'error'] as const) console[kind] = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  try {
    return { result: await (await import('@/lib/duplicates')).mergeDuplicates(shown), log: lines };
  } finally {
    Object.assign(console, real);
  }
}

async function cleanup() {
  const concert = { eventName: { startsWith: P } };
  await prisma.userConcert.deleteMany({ where: { concert } });
  await prisma.concert.deleteMany({ where: concert });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
  await prisma.jobRun.deleteMany({ where: { job: { in: ['duplicates', 'data-sanity'] } } });
}

async function setUp() {
  const { id: countryId, name, code } = await prisma.country.findFirstOrThrow();
  [countryName, countryCode] = [name, code];
  const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamp } });
  city = await prisma.cityMapping.create({ data: { originalCity: `${P}City`, cityNormalizedId, countryId, source: 'manual', latitude: 1, longitude: 1, ...stamp } });
  const artist = (name: string) => prisma.artist.create({ data: { name: P + name, ...stamp } });
  [head, support, guest, stranger] = [await artist('Head'), await artist('Support'), await artist('Guest'), await artist('Stranger')];
  const user = async (name: string) => (await prisma.user.create({ data: { username: P + name, hashedPassword: 'x', ...stamp } })).id;
  [anna, ben, cleo] = [await user('anna'), await user('ben'), await user('cleo')];
}

async function main() {
  const { betweenBatches, drainLoop } = await import('@/app/api/ingest/worker');
  const { findDuplicates, idsOf, LIMIT, waitingDuplicates } = await import('@/lib/duplicates');
  const { saveMark } = await import('@/lib/marks');
  await cleanup(); // of a run that was cut off
  await setUp();

  /** A page of a crawl: [number, day, venue, lineup] each. */
  const crawl = async (id: string, listings: [number, number, string, Named[]][]) => {
    const page = listings.map(([number, start, venue, lineup]) => {
      const date = new Date(start * 1000).toISOString().slice(0, 10);
      return { event_url: url(number), event_name: `${P}${number}`, date_start: date, date_end: date, venue, city: `${P}City`, country: countryName,
        performers: lineup.map((a) => a.name), ticket_links: [] };
    });
    await prisma.ingestBatch.create({ data: { batchId: P + id, received: page.length, payload: JSON.stringify(page), createdAt: Math.floor(Date.now() / 1000) } });
    await drainLoop();
    const { status, error } = await prisma.ingestBatch.findUniqueOrThrow({ where: { batchId: P + id } });
    if (status !== 'DONE') check(false, `the page ${id} is written: ${status}, ${error}`);
  };
  /** What the concerts of these days say. */
  const says = async (starts: number[]) => JSON.stringify(await Promise.all(starts.map(async (d) =>
    Promise.all((await concerts(d)).map(async (x) => [x.id, x.eventUrl, x.venue, JSON.parse(x.performers), await links(x.id)])))));

  console.log('— what is one show —');
  const unknown = day();
  const u1 = await stored(unknown, 9100001, 'TBD');
  const u2 = await stored(unknown, 9100002, 'Hall', [head, support], { postalCode: '10115', imageUrl: 'https://img.example/new.jpg' });
  const moved = day();
  const m1 = await stored(moved, 9100010, 'Hall', [head, guest], { postalCode: '10115', organizer: 'Old hand', organizerUrl: 'https://o.example' });
  const m2 = await stored(moved, 9105000, 'Club', [head, support], { ticketLinks: '["https://t.example"]' });
  const gone = day();
  const g1 = await stored(gone, 9100030, 'Hall', [head], { listed: NOW - 5 * DAY, delistedAt: NOW - DAY });
  const g2 = await stored(gone, 9100031, 'Club', [head], { listed: NOW });
  const past = TODAY - 20 * DAY;
  const p1 = await stored(past, 9100060, 'TBC', [head], { createdAt: NOW - 90 * DAY });
  const p2 = await stored(past, 9100061, 'Hall', [head], { createdAt: NOW - 90 * DAY });
  // A search had it first (#345)
  const elsewhere = day();
  const w1 = await stored(elsewhere, 9100070, 'Hall', [head], foundRow(head, elsewhere));
  const w2 = await stored(elsewhere, 9100071, 'Hall', [head, support]);
  // The last crawls read one full page: up to the day it begins with, nothing more
  const notRead = day();
  const r1 = await stored(notRead, 9100035, 'Hall', [head], { listed: NOW - 5 * DAY });
  const r2 = await stored(notRead, 9100036, 'Club', [head], { listed: NOW });
  const crawls = (listings: number) => prisma.ingestBatch.createMany({
    data: [3, 2, 1].map((n) => ({ batchId: `${P}${n}-${listings}-${countryCode}-p1`, status: 'DONE', payload: '', listings, firstDay: notRead, createdAt: NOW - n * DAY })),
  });
  await crawls(25);

  const two: [string, number][] = [];
  const apart = async (what: string, make: (start: number) => Promise<unknown>) => {
    const start = day();
    await make(start);
    two.push([what, start]);
  };
  await apart('two venues posted together', async (d) => [await stored(d, 9100020, 'Hall'), await stored(d, 9100021, 'Club')]);
  await apart('the later one gone', async (d) => [await stored(d, 9100040, 'Hall', [head], { listed: NOW }), await stored(d, 9100041, 'Club', [head], { listed: NOW - 5 * DAY })]);
  await apart('posted weeks later, and gone', async (d) =>
    [await stored(d, 9100045, 'Hall', [head], { listed: NOW }), await stored(d, 9105045, 'Club', [head], { listed: NOW - 5 * DAY, delistedAt: NOW - DAY })]);
  await apart('posted weeks later, and gone, though its pages still have it', async (d) => {
    const later = await stored(d, 9105048, 'Club', [head], { listed: NOW - 5 * DAY });
    await prisma.concertSource.create({ data: { ...foundRow(head, d, { venue: 'Club' }), concertId: later, lastSeenAt: NOW - 8 * DAY, listedAt: NOW - DAY } });
    await stored(d, 9100048, 'Hall', [head], { listed: NOW });
  });
  await apart('another headliner and bill', async (d) => [await stored(d, 9100050, 'TBD', [head, guest]), await stored(d, 9100051, 'Hall', [support, head])]);
  await apart('two bills with one band in common', async (d) => [await stored(d, 9100210, 'Hall', [head, support]), await stored(d, 9100211, 'Hall', [guest, support])]);
  await apart('a date that may be the day it was stored on', async (d) =>
    [await stored(d, 9100075, 'TBD', [head], { createdAt: d + 5 }), await stored(d, 9100076, 'Hall')]);
  await apart('two shows posted together, one of them again weeks later', async (d) => {
    const id = await stored(d, 9105050, 'Hall', [head, support]);
    await stored(d, 9100047, 'Club');
    await prisma.concertSource.create({ data: { sourceId: 'cm:9100046', concertId: id, eventUrl: url(9100046), lastSeenAt: NOW } });
  });
  await playlist(anna, u2, 'anna-2'); // on Spotify (#182)
  await playlist(ben, m1, 'ben-1');
  await playlist(ben, m2, 'ben-2');
  await trip(anna, 'the later one', [[u2, true], [m1, false]]); // saved trips (#217)
  const { id: bensTrip } = await trip(ben, 'both', [[m1, false], [m2, true]]);
  await prisma.tripTold.createMany({ data: [`near:${u2}`, `near:${m1}`, `near:${m2}`, `seen:${g2}`, 'visa:14'].map((what) => ({ tripId: bensTrip, what, at: 7 })) }); // what was told (#220)
  same((await findDuplicates()).map(idsOf), [[p1, p2], [u1, u2], [m1, m2], [g1, g2], [w1, w2]],
    'a past one, the unknown venue, the later posting, the listing that is gone, and what a search has found, too');

  console.log('— after a crawl —');
  let { result, log } = await run();
  same(result, { outcome: 'DONE', summary: '5 of 5 show(s) merged', error: null }, 'all five are merged');
  const line = log.find((l) => l.includes(`: ${u1} `)) ?? '';
  check(/^\[job=duplicates id=\w+\] \d{4}-/.test(line) && line.endsWith(`+ ${u2} "${P}9100002" at Hall (cm:9100002) → ${u1} "${P}9100002" at Hall`), `the log says which stays, its name and where: ${line}`);
  let [c] = await concerts(unknown);
  same([c.id, c.venue, c.eventUrl, c.eventName, c.postalCode, c.imageUrl], [u1, 'Hall', url(9100002), `${P}9100002`, '10115', 'https://img.example/new.jpg'],
    'unknown venue: the older id, what the listing with the venue says');
  same(await links(u1), 'Head* Support', 'and its lineup');
  [c] = await concerts(moved);
  same([c.id, c.venue, c.ticketLinks, c.postalCode, c.organizer], [m1, 'Club', '[{"url": "https://t.example/"}]', null, 'Old hand'],
    'a move: the new venue and its tickets, no old postal code; the organizer stays, the new one names none');
  same(await links(m1), 'Head* Support', 'who left the lineup is not linked any more');
  [c] = await concerts(gone);
  same([c.id, c.venue, c.delistedAt], [g1, 'Club', null], 'the old listing is gone: the new venue, and it is listed');
  same((await prisma.concertSource.findMany({ where: { concertId: { in: [u1, w1] } }, orderBy: { sourceId: 'asc' } })).map((s) => [s.sourceId, s.leads]),
    [['cm:9100001', false], ['cm:9100002', true], ['cm:9100071', true], [foundRow(head, elsewhere).sourceId, true]], 'the listing it follows now is marked, the only one of its kind');
  same((await concerts(elsewhere)).map((c) => [c.id, c.eventUrl]), [[w1, url(9100071)]], 'a listing comes before the page a search has found');
  for (const [what, start] of two) check((await concerts(start)).length === 2, `untouched: ${what}`);
  same((await prisma.concertSource.findMany({ where: { concertId: u1 }, orderBy: { sourceId: 'asc' } })).map((s) => s.sourceId), ['cm:9100001', 'cm:9100002'], 'both listings are its own');
  same([await alias(u2), await alias(m2), await alias(g2)], [u1, m1, g1], 'the merged ids still lead to it');
  same((await prisma.concertPlaylist.findMany({ where: { userId: { in: [anna, ben] } }, orderBy: { spotifyId: 'asc' } })).map((p) => [p.concertId, p.spotifyId]),
    [[u1, 'anna-2'], [m1, 'ben-1']], "a playlist moves along, unless the kept concert has the user's own");
  same((await prisma.trip.findMany({ where: { userId: { in: [anna, ben] } }, orderBy: { userId: 'asc' }, include: { concerts: { orderBy: { concertId: 'asc' } } } })).map((t) => [t.name, t.version, t.concerts.map((c) => [c.concertId, c.must])]),
    [['the later one', 2, [[u1, true], [m1, false]]], ['both', 2, [[m1, true]]]], 'a saved trip keeps the concert, once, and a must stays one; a page open on it sees another version');
  same((await prisma.tripTold.findMany({ where: { tripId: bensTrip, OR: [u1, m1, g1].map((id) => ({ what: { endsWith: `:${id}` } })) }, orderBy: { what: 'asc' } })).map((t) => t.what).sort(), [`near:${u1}`, `near:${m1}`, `seen:${g1}`].sort(),
    'what the user was told about one listing, or turned down, counts for the other');
  let before = await everything();
  ({ result } = await run());
  check(result?.outcome === 'DONE' && result.summary === 'no show is stored more than once' && await everything() === before, 'a second run finds nothing');
  same((await concerts(notRead)).map((x) => x.id), [r1, r2], 'nobody has looked yet whether the older listing is gone: two shows');
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
  await crawls(24); // to the end
  await run();
  same((await concerts(notRead)).map((x) => [x.id, x.venue]), [[r1, 'Club']], 'the next crawls did, and it is: one');
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });

  console.log('— three listings, and an id merged before —');
  const three = day();
  const t1 = await stored(three, 9100080, 'TBD');
  const t2 = await stored(three, 9100081, 'tbc', [head, support]);
  const t3 = await stored(three, 9109000, 'Hall', [head, support, guest]);
  await prisma.concertAlias.create({ data: { oldId: 900_000_001, concertId: t2, createdAt: NOW } });
  await run();
  same((await concerts(three)).map((x) => [x.id, x.venue]), [[t1, 'Hall']], 'one concert');
  same(await links(t1), 'Head* Support Guest', 'with the whole lineup');
  same([await alias(900_000_001), await alias(t2), await alias(t3)], [t1, t1, t1], 'every old id leads straight to it');

  console.log('— an artist linked only on the other copy —');
  const partly = day();
  const a1 = await stored(partly, 9100090, 'TBD', [head, support, stranger]);
  await stored(partly, 9100091, 'Hall', [head, support], { linked: [head] });
  const filtered = day();
  // The stranger has left the bill
  const f1 = await stored(filtered, 9100095, 'TBD', [head, support], { linked: [head, support, stranger] });
  const f2 = await stored(filtered, 9100096, 'Hall', [head, support, guest], { linked: [support, guest, stranger] });
  await prisma.artistConcert.updateMany({ where: { concertId: f2 }, data: { createdAt: NOW - 3 * DAY } });
  await prisma.artistConcert.updateMany({ where: { concertId: f1, artistId: stranger.id }, data: { createdAt: NOW - 8 * DAY } });
  await prisma.artistConcert.updateMany({ where: { concertId: f2, artistId: support.id }, data: { tellSince: NOW - 9 * DAY } });
  await run();
  same(await links(a1), 'Head* Support', 'linked because the lineup names them, others not');
  same(await links(f1), 'Head* Support Guest', 'the headliner is the first of the lineup, and who is not on it is not linked');
  const link = (artist: { id: number }) => prisma.artistConcert.findUniqueOrThrow({ where: { artistId_concertId: { artistId: artist.id, concertId: f1 } } });
  const joined = async (artist: { id: number }) => (await link(artist)).createdAt;
  same(await joined(guest), NOW - 3 * DAY, 'who comes from the other copy keeps the day they joined, or they would be news');
  same([await joined(support), (await link(support)).tellSince], [NOW - 3 * DAY, NOW - 9 * DAY], 'who is on both has the earlier day, and since when it is news with it');
  same(await joined(head), NOW, 'who is only on the kept one has their own');

  console.log('— one show under different headliners (#135) —');
  const fest = day();
  const o1 = await stored(fest, 9100200, 'Hall', [guest], { organizer: 'The band', organizerUrl: 'https://band.example', postalCode: '10115' });
  const o2 = await stored(fest, 9100201, 'Hall', [head, support, guest, stranger]);
  await mark(anna, o1, 'GOING', 'With the band');
  await mark(ben, o2, 'INTERESTED');
  const swapped = day();
  await stored(swapped, 9100220, 'Hall', [head, support]);
  await stored(swapped, 9100221, 'Hall', [support, head], { ticketLinks: '["https://t.example"]' });
  await run();
  [c] = await concerts(fest);
  same([c.id, c.eventName, c.eventUrl, c.organizer, c.organizerUrl, c.postalCode], [o1, `${P}9100201`, url(9100201), null, null, '10115'],
    'the festival, under the older id; the band does not organize it');
  same(await links(o1), 'Head* Support Guest Stranger', 'with everybody on its bill');
  let rows = await marks([o1, o2]);
  same([anna, ben].map((u) => rows.get(u)).map((r) => [r?.concertId, r?.status, r?.notes]), [[o1, 'GOING', 'With the band'], [o1, 'INTERESTED', null]], 'marks on either copy stay');
  [c] = await concerts(swapped);
  same([c.eventUrl, c.ticketLinks], [url(9100221), '[{"url": "https://t.example/"}]'], 'the same bill in another order: the later listing');

  const chains: [number, number[], number][] = [];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) { // the three in every order of their ids
    let [d, n, ids] = [day(), 9200000 + 10 * chains.length, [] as number[]];
    const bandsOwn = [() => stored(d, n, 'Hall', [guest]), () => stored(d, n + 1, 'Hall', [support]), () => stored(d, n + 2, 'Hall', [head, support, guest])];
    for (const i of order) ids.push(await bandsOwn[i]());
    chains.push([d, ids, 3]);
    // The bill's other listing knows no venue, one of its bands was announced elsewhere before
    [d, n, ids] = [day(), 9300000 + 10 * chains.length, []];
    const elsewhere = [() => stored(d, n, 'TBD', [head]), () => stored(d, n + 1, 'Club', [support]), () => stored(d, n + 20000, 'Hall', [head, support])];
    for (const i of order) ids.push(await elsewhere[i]());
    chains.push([d, ids, 2]);
  }

  console.log('— more than after a crawl: an admin looks first —');
  before = await everything();
  ({ result, log } = await run());
  check(result?.outcome === 'PARTIAL' && result.summary === '12 shows are stored more than once' && !!result.error?.includes(String(LIMIT)) && await everything() === before,
    `12 at once: nothing is merged (${result?.outcome}: ${result?.summary}. ${result?.error})`);
  same(log.filter((l) => l.includes('] not merged: ')).length, 12, 'the log lists them');
  /** What the page lists once the run's row is written. */
  const listed = async () => {
    for (let i = 0; i < 200 && (await prisma.jobRun.count({ where: { job: 'duplicates', outcome: 'RUNNING' } })) > 0; i++) await new Promise((r) => setTimeout(r, 10));
    return (await waitingDuplicates()).map(idsOf);
  };
  const shown = await listed();
  same(shown, chains.map(([, ids]) => ids), 'the admin sees all of them');
  ({ result } = await run([shown[0], [shown[1][0], shown[1][1]], [u1, m1]]));
  same(result, { outcome: 'PARTIAL', summary: '1 of 3 show(s) merged', error: '11 have changed since the list was made, or are new' },
    'only what they have seen is merged: not a show that has another concert by now, nor what is none');
  same(await listed(), shown.slice(1), 'the page lists the rest');
  before = await everything();
  ({ result } = await run([[u1, m1]]));
  check(result?.outcome === 'PARTIAL' && result.summary === '0 of 1 show(s) merged' && await everything() === before, `none of them is the same any more: it does not say that all is well (${result?.summary})`);
  ({ result } = await run(shown));
  same(result, { outcome: 'DONE', summary: '11 of 12 show(s) merged', error: null }, 'the others');
  const left = [];
  for (const [d] of chains) left.push(await Promise.all((await concerts(d)).map(async (x) => [x.id, x.venue, JSON.parse(x.performers).length, (await links(x.id)).split(' ').length])));
  same(left, chains.map(([, ids, k]) => [[ids[0], 'Hall', k, k]]), 'two bands and the evening they share are one, whichever came first');
  same(await listed(), [], 'nothing waits for them any more');

  console.log('— the next crawl brings nothing back —');
  const settled = [unknown, moved, fest, swapped, chains[0][0]];
  const was = await says(settled);
  const all = [head, support, guest, stranger];
  const listings: Parameters<typeof crawl>[1] = [
    [9100001, unknown, 'TBD', [head]], [9100002, unknown, 'Hall', [head, support]],
    [9100010, moved, 'Hall', [head, guest]], [9105000, moved, 'Club', [head, support]],
    [9100200, fest, 'Hall', [guest]], [9100201, fest, 'Hall', all],
    [9100220, swapped, 'Hall', [head, support]], [9100221, swapped, 'Hall', [support, head]],
    [9200000, chains[0][0], 'Hall', [guest]], [9200001, chains[0][0], 'Hall', [support]], [9200002, chains[0][0], 'Hall', [head, support, guest]],
  ];
  for (const [i, page] of [listings, [...listings].reverse(), listings].entries()) {
    await crawl(`again-${i}`, page);
    same(await says(settled), was, `${i === 1 ? 'in the opposite order' : 'the same listings'}: nothing changes`);
  }

  console.log("— the users' marks and notes —");
  const both = day();
  const [b1, b2] = [await stored(both, 9100100, 'TBD'), await stored(both, 9100101, 'Hall')];
  await mark(anna, b1, 'INTERESTED', 'Ask Eva', false, NOW - 5 * DAY);
  await mark(anna, b2, 'GOING', 'Got two tickets', true);
  await mark(ben, b2, 'INTERESTED', 'From the new one');
  await mark(cleo, b1, 'GOING');
  await mark(cleo, b2, 'NONE', '  ');
  ({ log } = await run());
  check(log.some((l) => l.endsWith('; 3 user(s) had marked it')), 'the log says that users are affected');
  rows = await marks([b1, b2]);
  same([rows.size, ...[...rows.values()].map((r) => r.concertId)], [3, b1, b1, b1], 'one row each, on the kept concert');
  const r = rows.get(anna)!;
  same([r.status, r.notes, r.isPrivate, r.createdAt, r.updatedAt], ['GOING', 'Ask Eva\n\nGot two tickets', true, NOW - 5 * DAY, NOW - DAY], 'marked twice: the stronger mark, both notes, private');
  same([rows.get(ben)?.status, rows.get(ben)?.notes], ['INTERESTED', 'From the new one'], 'marked on the merged one only: it moves');
  same([rows.get(cleo)?.status, rows.get(cleo)?.notes], ['GOING', null], 'a mark is stronger than none');

  console.log('— one that can not be merged —');
  const long = day();
  const [l1, l2] = [await stored(long, 9100120, 'TBD'), await stored(long, 9100121, 'Hall')];
  await mark(anna, l1, 'GOING', 'ä'.repeat(20_000));
  await mark(anna, l2, 'GOING', 'ö'.repeat(20_000));
  before = await everything();
  ({ result } = await run());
  check(result?.outcome === 'PARTIAL' && result.summary === '0 of 1 show(s) merged' && !!result.error?.includes('too long') && await everything() === before,
    `notes that do not fit: nothing is changed, and it says so (${result?.outcome}: ${result?.error})`);
  const ok = day();
  await stored(ok, 9100110, 'TBD');
  await stored(ok, 9100111, 'Hall');
  ({ result } = await run());
  same([result?.outcome, result?.summary, (await concerts(ok)).length, (await concerts(long)).length], ['PARTIAL', '1 of 2 show(s) merged', 1, 2], 'the other one is merged all the same');
  await prisma.userConcert.deleteMany({ where: { concertId: l2 } });

  console.log('— a click at the same moment —');
  const lost: string[] = [];
  for (let i = 0; i < 48; i++) {
    const d = day();
    const ids = [await stored(d, 9400000 + 2 * i, 'TBD'), await stored(d, 9400001 + 2 * i, 'Hall')];
    const clicked = ids[i % 2]; // the one that stays, or the one that goes
    for (const [n, id] of ids.entries()) if ((i >> 1) & (n + 1)) await mark(anna, id, 'NONE'); // marked before: neither, one, the other, both
    const click = new Promise((r) => setTimeout(r, i / 2)).then(() => saveMark(anna, clicked, { status: 'GOING' })).catch(String);
    const [{ result: ended }, at] = await Promise.all([run([ids]), click]);
    const rows = await prisma.userConcert.findMany({ where: { userId: anna, concertId: { in: ids } } });
    if (ended?.summary !== '1 of 1 show(s) merged' || rows.length !== 1 || rows[0].concertId !== ids[0] || rows[0].status !== 'GOING') lost.push(`${i}: ${JSON.stringify(ended)}, ${at}, ${JSON.stringify(rows)}`);
  }
  same(lost, [], 'it is not lost, in 48 tries');
  same(await saveMark(anna, 2_000_000_000, { status: 'GOING' }), null, 'a concert that never was: no mark');
  const d = day();
  const pair = [await stored(d, 9400100, 'TBD'), await stored(d, 9400101, 'Hall')];
  const { userConcert } = prisma;
  let merges = 0;
  // The merge runs right between the look-up of the concert and the write
  Object.assign(prisma, { userConcert: new Proxy(userConcert, { get: (t, method) => (method !== 'upsert' ? Reflect.get(t, method) : async (args: Prisma.UserConcertUpsertArgs) => {
    if (merges++ === 0) await run([pair]);
    return userConcert.upsert(args);
  }) }) });
  const at = await saveMark(anna, pair[1], { status: 'GOING' }).finally(() => Object.assign(prisma, { userConcert }));
  same([at, merges, (await prisma.userConcert.findMany({ where: { userId: anna, concertId: { in: pair } } })).map((x) => [x.concertId, x.status])], [pair[0], 2, [[pair[0], 'GOING']]],
    'its concert goes away after it was looked up: the mark is on the one that stays');

  console.log('— the deadline —');
  const { DEADLINE } = await import('@/lib/duplicates');
  const { $transaction } = prisma;
  const inTime = DEADLINE.seconds;
  await run(); // what the checks above have left
  const pairs: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const at = day();
    pairs.push([await stored(at, 9400110 + 2 * i, 'TBD'), await stored(at, 9400111 + 2 * i, 'Hall')]);
  }
  // The first merge of a run takes until the time is up
  const slowly = async (shown?: number[][]) => {
    let calls = 0;
    const slow = async (...args: unknown[]) => {
      if (calls++ === 0) await new Promise((r) => setTimeout(r, 1300));
      return (($transaction as unknown) as (...a: unknown[]) => unknown).apply(prisma, args);
    };
    DEADLINE.seconds = 1;
    Object.assign(prisma, { $transaction: slow });
    return run(shown).finally(() => { DEADLINE.seconds = inTime; Object.assign(prisma, { $transaction }); });
  };
  ({ result } = await slowly(pairs));
  same([result?.outcome, result?.summary, result?.error], ['PARTIAL', '1 of 4 show(s) merged', 'It took too long: 3 are left'], 'time is up: it stops after the show it is at, and says what is left');
  ({ result } = await slowly());
  same([result?.outcome, result?.summary, result?.error], ['PARTIAL', '1 of 3 show(s) merged', 'It took too long: 2 are left'], 'so does the run after a crawl');
  ({ result } = await run());
  same([result?.outcome, result?.summary], ['DONE', '2 of 2 show(s) merged'], 'the next run merges them');

  console.log('— the end of a crawl —');
  const crawled = day();
  const [e1, e2] = [await stored(crawled, 9100300, 'TBD'), await stored(crawled, 9100301, 'Hall')];
  const [n1, n2] = [await stored(day(), 9100302, 'TBD'), await stored(days * DAY + TODAY - DAY, 9100303, 'Hall')];
  await mark(anna, n1, 'GOING', 'a'.repeat(40_000));
  await mark(anna, n2, 'GOING', 'b'.repeat(40_000));
  ({ result } = await run());
  same([(await concerts(crawled)).map((x) => x.id), await alias(e2)], [[e1], e1], 'a pair it has left behind is one concert');
  same(result?.outcome, 'PARTIAL', 'another could not be merged, and the run says so');

  console.log('— not beside a batch —');
  let inside = true;
  const free = await betweenBatches(async () => { inside = await betweenBatches(async () => {}); });
  same([free, inside], [true, false], 'while something else has the turn, it is refused');
  same(await betweenBatches(async () => {}), true, 'afterwards it is free again');
}

main()
  .catch((e) => { console.error(e); failed++; })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
