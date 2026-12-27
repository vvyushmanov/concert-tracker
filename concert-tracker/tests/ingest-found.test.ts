/**
 * Integration test for what a search has found (#345, lib/ingest/found.ts): which concert it belongs to, what that one
 * shows from then on, in both directions, and that neither the next crawls nor the next answers double, undo or end
 * anything. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/ingest-found.test.ts
 */
import './require-test-db';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { mergeDuplicates } from '@/lib/duplicates';
import { normalizeCity } from '@/lib/ingest/city';
import { writePage } from '@/lib/ingest/page';
import { retellAll } from '@/lib/ingest/retell';
import { readSaid } from '@/lib/ingest/said';
import { prisma } from '@/lib/prisma';

const P = '__test_found_';
const DAY = 86400;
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
type Rec = Record<string, unknown>;

const [head, support, guest] = ['Headliner', 'Support', 'Guest'].map((n) => P + n);
const [town, away, third, nearby] = ['City', 'Faraway', 'Third', 'Nearby'].map((n) => P + n);
const day = (text: string) => Date.parse(`${text}T00:00:00Z`) / 1000;
const url = (number: number) => `https://en.concerts-metal.com/concert_-_${P}x-${9_600_000 + number}.html`;
const cm = (number: number) => `cm:${9_600_000 + number}`;
const tour = `https://band.example/${P}tour`;
const [D1, D2, D3] = ['2027-05-20', '2027-05-21', '2027-05-22'];
const on = (start: string, end: string | null = start) => ({ date_start: start, date_end: end });

/** A listing of the crawl. */
const listing = (number: number, over: Rec = {}): Rec => ({
  event_url: url(number), event_name: P + 'Night', ...on(D1), venue: P + 'Hall', city: town, country: 'Germany', performers: [head, support], ticket_links: [], ...over,
});
/** What a search has found of one artist, as little as a band's own page says. */
const found = (artist: string, over: Rec = {}): Rec => ({ artist, event_url: tour, ...on(D1, null), venue: null, city: town, country: 'Germany', performers: [], ...over });

const ours = { eventUrl: { contains: P } } satisfies Prisma.ConcertWhereInput;
let clock = Math.floor(Date.now() / 1000) - 60 * DAY;
let lines: string[] = [];
/** One page or answer, a day after the last one. What it couldn't store is a failure. */
async function write(...records: Rec[]) {
  clock += DAY;
  const real = { log: console.log, warn: console.warn, error: console.error };
  lines = [];
  for (const level of ['log', 'warn', 'error'] as const) console[level] = (...args: unknown[]) => void lines.push(args.map(String).join(' ').replace('[t] ', ''));
  let result;
  try {
    result = await writePage(records, { observedAt: clock, tag: '[t]' });
  } finally {
    Object.assign(console, real);
  }
  if (result.rejected.length) check(false, `not written: ${result.rejected.map((r) => r.reason).join(', ')}`);
  return result;
}
const all = () => prisma.concert.findMany({ where: ours, orderBy: { id: 'asc' }, include: { cityMapping: true, sources: { orderBy: { sourceId: 'asc' } }, artists: { include: { artist: true }, orderBy: { artistId: 'asc' } } } });
type Concert = Awaited<ReturnType<typeof all>>[number];
const short = (name: string) => name.replaceAll(P, '');
const bill = (c: Concert) => (JSON.parse(c.performers) as string[]).map(short).join(' ');
const linked = (c: Concert) => c.artists.map((a) => short(a.artist.name) + (a.isPrimary ? '*' : '')).join(' ');
const offers = (c: Concert) => (JSON.parse(c.ticketLinks) as { url: string }[]).map((l) => l.url);
const days = (c: Concert) => [c.dateStart, c.dateEnd].map((d) => new Date(d * 1000).toISOString().slice(5, 10)).join('…');
const ids = new Map<string, number>();
/** "web:Headliner:2027-05-20" for its row. */
const row = (sourceId: string) => sourceId.replace(/^web:(\d+)/, (_, id) => `web:${[...ids].find(([, n]) => n === Number(id))?.[0] ?? id}`);
/** What of each concert is told in short: its days, city, venue, bill, sources. */
async function told() {
  for (const a of await prisma.artist.findMany({ where: { name: { startsWith: P } } })) ids.set(short(a.name), a.id);
  return (await all()).map((c) => [days(c), short(c.cityMapping.originalCity), short(c.venue), bill(c), c.sources.map((s) => row(s.sourceId)).join(' ')]);
}
/** Everything a page could change, without the times. */
const state = async () => JSON.stringify((await all()).map(({ updatedAt: _u, sources, ...c }) => ({ ...c, sources: sources.map(({ lastSeenAt: _l, listedAt: _s, ...s }) => s) })));
const idOf = async (i = 0) => (await all())[i].id;

async function wipe() {
  await prisma.concert.deleteMany({ where: ours });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  ids.clear();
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

async function which() {
  await section('a stored show: attached, not doubled');
  await write(listing(1));
  const first = await idOf();
  let done = await write(found(head, { venue: P + 'HALL', pages: ['https://hall.example/7'] }));
  same([done.concerts_created, await told()], [0, [['05-20…05-20', 'City', 'Hall', 'Headliner Support', `${cm(1)} web:Headliner:${D1}`]]], 'found again on another page: one concert');
  const [{ sources: [, web] }] = await all();
  same([web.eventUrl, JSON.parse(web.pages!), web.leads, web.firstSeenAt, web.lastSeenAt, web.goneAt], [tour, [tour, 'https://hall.example/7'], true, clock, clock, null], 'its pages, and since when');
  let was = await state();
  for (let i = 0; i < 3; i++) {
    done = await write(listing(1));
    done = await write(found(head, { venue: P + 'HALL', pages: ['https://hall.example/7'] }));
    if (lines.length > 0 || done.concerts_updated > 0) check(false, `said: ${lines}`);
  }
  same([await state() === was, await idOf()], [true, first], 'three crawls and three answers later: nothing doubled, undone or ended, nothing said');
  const seen = clock;
  clock -= 10 * DAY;
  await write(found(head, { venue: P + 'Elsewhere' }));
  clock = seen;
  same([await state() === was, lines.some((l) => l.includes('keeping the newer data'))], [true, true], 'an answer that is older than the last one is not taken');

  await section('a new show: stored once');
  done = await write(found(head));
  same([done.concerts_created, await told(), linked((await all())[0])], [1, [['05-20…05-20', 'City', '', 'Headliner', `web:Headliner:${D1}`]], 'Headliner*'], 'a concert that only a search knows');
  same([(await all())[0].eventName, (await all())[0].eventUrl], [head, tour], 'called after whom it was asked about, with the address of the page');
  was = await state();
  done = await write(found(head), found(head));
  same([done.concerts_created, await state() === was], [0, true], 'the same answer, twice in it: nothing changes');
  await write(found(support));
  same(await told(), [['05-20…05-20', 'City', '', 'Headliner', `web:Headliner:${D1}`], ['05-20…05-20', 'City', '', 'Support', `web:Support:${D1}`]], 'two artists that day in that town, and nothing says that they play together: two');
  await write(found(support, { performers: [head] }));
  same((await told()).length, 2, 'a page that says so later: until the duplicates are merged');

  await section('two artists of one evening');
  await write(found(head, { venue: P + 'Hall' }), found(support, { performers: [head], venue: P + 'Hall', event_url: `https://hall.example/${P}1` }));
  same((await told()).map((t) => t.slice(3)), [['Headliner Support', `web:Headliner:${D1} web:Support:${D1}`]], 'one concert with both');
  same((await all())[0].sources.map((s) => s.leads), [true, false], 'one of them speaks for the search');

  await section('two shows of one band on one day');
  const both = [found(head, { also: [{ city: away, country: 'Germany' }] }), found(head, { city: away, also: [{ city: town, country: 'Germany' }] })];
  await write(...both);
  same((await told()).map((t) => [t[1], t[4]]), [['City', `web:Headliner:${D1}`], ['Faraway', `web:Headliner:${D1}:2`]], 'the answer names both: two concerts');
  was = await state();
  await write(...[...both].reverse());
  same(await state() === was, true, 'and in the other order the next time');
  await write(listing(1, { city: away }));
  same((await told()).map((t) => [t[1], t[4]]), [['City', `web:Headliner:${D1}`], ['Faraway', `${cm(1)} web:Headliner:${D1}:2`]], 'a listing joins the one in its city');
  await wipe();
  await write(found(head));
  await write(found(head, { city: away }));
  same((await told()).map((t) => [t[1], t[4]]), [['Faraway', `web:Headliner:${D1}`]], 'another town the next time, and nothing of the first one: it is there now');

  await section('one page, many dates');
  await write(...[D1, D2, D3].map((d) => found(head, on(d, null))));
  same((await told()).map((t) => t[0]), ['05-20…05-20', '05-21…05-21', '05-22…05-22'], 'three evenings of a tour page are three concerts');
  await write(listing(1, on(D2)));
  same((await told()).map((t) => t[4]), [`web:Headliner:${D1}`, `${cm(1)} web:Headliner:${D2}`, `web:Headliner:${D3}`], 'a listing joins the one of its day');

  await section('two evenings in one hall');
  const nights = [listing(1), listing(2, on(D2))];
  await write(...nights);
  await write(found(head, { ...on(D1, D2), city: nearby }));
  const two = [['05-20…05-20', `${cm(1)} web:Headliner:${D1}`], ['05-21…05-21', cm(2)]];
  same((await told()).map((t) => [t[0], t[4]]), two, 'one line on the page of the band, two listings: with the first of them');
  await wipe();
  await write(found(head, { ...on(D1, D2), city: nearby }));
  await write(...nights);
  same((await told()).map((t) => [t[0], t[4]]), two, 'and the same when the page was first');

  await section('a festival ground between two towns');
  const fest = { ...on(D1, D3), event_name: P + 'Ironwood Festival 2027', venue: P + 'Park' };
  await write(listing(1, { ...fest, city: nearby }));
  // Each answer says it in another way: one day of it, all of them, the one town, the other
  const ways = [{ ...fest, ...on(D1, null) }, { ...fest, ...on(D2, null) }, fest, { ...fest, city: nearby }, { ...fest, ...on(D3, null), city: nearby }];
  for (const way of [...ways, ...ways]) await write(found(head, way));
  same((await told()).map((t) => [t[0], t[1], t[4]]), [['05-20…05-22', 'Nearby', `${cm(1)} web:Headliner:${D1} web:Headliner:${D2}`]], 'ten answers: one concert, and one row for each day that was named by itself');
  await wipe();
  await write(found(head, { ...fest, ...on(D1, null) }), found(head, { ...fest, ...on(D3, null) }));
  await told(); // learns the artist's id
  const rows = [D1, D2, D3].map((d) => `web:Headliner:${d}`);
  for (const way of [...ways, ...ways]) await write(found(head, way));
  same((await all()).flatMap((c) => c.sources.map((s) => row(s.sourceId))).sort(), rows, 'where only a search knows it, too');
  await mergeDuplicates();
  same((await told()).map((t) => [t[0], t[1], t[4]]), [['05-20…05-22', 'City', rows.join(' ')]], 'two concerts of one answer are one once the job has looked, in the town that was named first');
  await wipe();
  const cities = async () => (await all()).flatMap((c) => c.sources.map((s) => JSON.parse(s.said!) as Rec)).map((s) => [s.city, s.city_on_pages].map((c) => c && short(c as string)));
  await write(found(head, { venue: P + 'Hall' }));
  await write(found(head, { venue: P + 'Hall', city: nearby }));
  same(await cities(), [['City', 'Nearby']], 'the same house in the next town: it stays, and what its pages say is kept, to find it there (lib/lookAgain.ts)');
  await write(found(head, { venue: P + 'Hall' }));
  same(await cities(), [['City', undefined]], 'until they say what we do');
  await wipe();
  await write(found(head, { venue: P + 'Hall' }));
  await write(found(head, { venue: P + 'Club', city: nearby }));
  same((await told()).map((t) => [t[1], t[2], t[4]]), [['Nearby', 'Club', `web:Headliner:${D1}`]], 'another house in the next town: it has moved');
}

async function gaps() {
  await section('the crawl leads, the page fills');
  await write(listing(1, { venue: 'TBD', image_url: null, ticket_links: ['lkt_1.html'] }));
  const first = await idOf();
  const says = { venue: P + 'Arena', image_url: 'https://img.example/1.jpg', performers: [guest], event_name: P + 'Tour', ticket_links: [{ url: 'https://t.example/1', price: '45 EUR' }] };
  await write(found(head, says));
  let [c] = await all();
  same([c.id, short(c.venue), c.imageUrl, bill(c), linked(c), short(c.eventName), c.eventUrl], [first, 'Arena', 'https://img.example/1.jpg', 'Headliner Support Guest', 'Headliner* Support Guest', 'Night', url(1)],
    'the venue, the picture, who else plays; what the listing says stays');
  same(offers(c), ['https://en.concerts-metal.com/lkt_1.html', 'https://t.example/1'], 'both offer tickets, as whole addresses');
  check(lines.some((l) => l.includes(`venue 'TBD' → '${P}Arena' (web:`)), 'the log names who filled it');
  await write(listing(1, { venue: 'TBD', ticket_links: ['lkt_1.html'] }));
  same([short((await all())[0].venue), bill((await all())[0])], ['Arena', 'Headliner Support Guest'], 'the next crawl takes nothing of it away');
  await write(found(head));
  [c] = await all();
  same([short(c.venue), c.imageUrl, bill(c), offers(c).length], ['Arena', 'https://img.example/1.jpg', 'Headliner Support Guest', 2], 'nor does an answer that leaves it out');
  await write(found(head, { dropped: { fields: ['venue', 'image_url', 'ticket_links'], performers: [guest] } }));
  [c] = await all();
  same([c.venue, c.imageUrl, bill(c), linked(c), offers(c)], ['TBD', null, 'Headliner Support', 'Headliner* Support', ['https://en.concerts-metal.com/lkt_1.html']], 'the page no longer has it: empty again');
  await write(listing(1, { venue: P + 'Hall' }));
  await write(found(head, { venue: P + 'Club' }));
  same(short((await all())[0].venue), 'Hall', 'where both know it, the crawl does');

  await section('the page was first, the crawl fills');
  await write(found(head, { venue: P + 'Arena', image_url: 'https://img.example/1.jpg' }));
  const id = await idOf();
  await prisma.artistConcert.updateMany({ where: { concertId: id }, data: { createdAt: 5 } });
  await write(listing(1, { venue: null, image_url: null, organizer: P + 'Promoter' }));
  [c] = await all();
  same([(await all()).length, c.id, c.eventUrl, short(c.eventName), short(c.venue), c.imageUrl, short(c.organizer!), linked(c)], [1, id, url(1), 'Night', 'Arena', 'https://img.example/1.jpg', 'Promoter', 'Headliner* Support'],
    'the same concert follows the listing, and keeps what only the page says');
  same(c.artists.find((a) => a.artist.name === head)!.createdAt, 5, 'who was there is no news');
  const was = await state();
  for (let i = 0; i < 3; i++) await write(listing(1, { venue: null, image_url: null, organizer: P + 'Promoter' }));
  same(await state() === was, true, 'three crawls later: the same');

  await section('a festival');
  await write(listing(1, { ...on(D1, D3), event_name: P + 'Ironwood Open Air', performers: [support, guest] }));
  await write(found(head, { ...on(D2, null), event_name: P + 'Ironwood Open Air 2027' }));
  same((await told()).map((t) => [t[0], t[3], t[4]]), [['05-20…05-22', 'Support Guest Headliner', `${cm(1)} web:Headliner:${D2}`]], "a band's own day at one of the crawl: on its bill, and it lasts as long as it did");
  await wipe();
  await write(found(head, { ...on(D2, null), event_name: P + 'Ironwood Open Air' }), found(support, { ...on(D1, D3), event_name: P + 'Ironwood Open Air', performers: [head] }));
  same((await told()).map((t) => [t[0], t[3]]), [['05-20…05-22', 'Headliner Support']], 'of two bands that only a search knows: as long as they say together');
  await write(found(head, { ...on(D2, null), event_name: P + 'Ironwood Open Air' }));
  same((await told()).map((t) => t[0]), ['05-20…05-22'], 'and the next answer makes it no shorter');
}

async function goneAndBack() {
  await section('the listing vanishes, and comes back');
  await write(listing(1, { venue: P + 'Hall' }));
  await write(found(head, { venue: P + 'Club', performers: [guest] }));
  const id = await idOf();
  /** As lib/delisted.ts does once three crawls have missed it. */
  const vanish = async () => {
    await prisma.concertSource.update({ where: { sourceId: cm(1) }, data: { goneAt: clock } });
    await quietly(() => retellAll([id], '[t]'));
  };
  await vanish();
  let [c] = await all();
  same([c.id, short(c.venue), c.eventUrl, bill(c)], [id, 'Club', tour, 'Headliner Support Guest'], 'the page speaks for it, and nobody leaves the bill');
  await write(listing(1, { venue: P + 'Hall' }));
  [c] = await all();
  same([c.id, short(c.venue), c.eventUrl, c.sources[0].goneAt], [id, 'Hall', url(1), null], 'back again: the crawl does');
  await vanish();
  await write(listing(2, { venue: P + 'Hall' }));
  same((await told()).map((t) => t[4]), [`${cm(1)} ${cm(2)} web:Headliner:${D1}`], 'posted again under another number: the same concert');
}
async function quietly(work: () => Promise<unknown>) {
  const { log } = console;
  console.log = () => {};
  try {
    await work();
  } finally {
    console.log = log;
  }
}

async function moves() {
  await section('found for one concert, and it is another');
  await write(listing(1, { performers: [support], event_name: P + 'Ironwood Fest' }));
  await write(found(head, { event_name: P + 'Ironwood Fest', performers: [support] }));
  same((await told()).map((t) => t[3]), ['Support Headliner'], 'an evening that is called alike');
  await write(listing(2, { performers: [head, guest], venue: P + 'Arena', event_name: P + 'Other' }));
  await write(found(head, { venue: P + 'Arena', event_name: P + 'Other', dropped: { performers: [support] } }));
  same((await told()).map((t) => [t[3], t[4]]), [['Support', cm(1)], ['Headliner Guest', `${cm(2)} web:Headliner:${D1}`]], 'a show of its own is stored since: it goes there, and the first one is as it was');

  await section('to whom a new link is news');
  const waited = clock - 90 * DAY;
  const { id: known } = await prisma.artist.create({ data: { name: guest, createdAt: clock, updatedAt: clock } });
  const answer = await prisma.searchAnswer.create({ data: { artistId: known, name: guest, engine: 'e', model: 'm', question: 1, check: 1, why: 'round', beyond: '', crawled: false, leftOut: 0, state: 'CHECKED', askedAt: clock - 20 * DAY, price: 0 } });
  await write(found(head, { performers: [support, guest], tell_since: waited }));
  same((await all())[0].artists.map((a) => [short(a.artist.name), a.tellSince]).sort(), [['Guest', null], ['Headliner', waited], ['Support', waited]], 'of who else plays, too, unless an earlier answer about them hadn’t got it');
  await prisma.searchAnswer.delete({ where: { id: answer.id } });

  await section('who was found for longer than the concert is there is no news');
  const later = clock;
  clock = Math.floor(Date.now() / 1000) - 10 * DAY; // the clock of this test is in the future by now, and no link is
  await write(listing(1, { performers: [support], event_name: P + 'Ironwood Fest' }));
  await write(found(head, { event_name: P + 'Ironwood Fest' }));
  const since = clock;
  await write(listing(2, { performers: [guest], city: away, event_name: P + 'Blackmoor Fest' }));
  await write(found(head, { city: away, event_name: P + 'Blackmoor Fest' }));
  same((await told()).map((t) => [t[1], t[3]]), [['City', 'Support'], ['Faraway', 'Guest Headliner']], 'it is another festival');
  const link = (await all())[1].artists.find((a) => a.artist.name === head)!;
  same([link.createdAt, since < Date.now() / 1000 - DAY], [since, true], 'the link is as old as its source');
  clock = later;
}

async function rejected() {
  await section('what no search may deliver');
  const refused = async (over: Rec) => {
    clock += DAY;
    const real = console.warn;
    console.warn = () => {};
    try {
      return (await writePage([found(head, over)], { observedAt: clock, tag: '[t]' })).rejected.map((r) => `${r.kind}: ${r.reason}`).join();
    } finally {
      console.warn = real;
    }
  };
  for (const [over, reason] of [
    [{ artist: ' ' }, 'no artist'],
    [{ artist: 'x'.repeat(256) }, 'artist longer than 255 characters'],
    [{ event_url: url(1) }, 'event_url is no page of a search'],
    [{ event_url: 'javascript:alert(1)' }, 'event_url is no page of a search'],
    [{ pages: ['x'] }, 'pages is not a list of addresses'],
    [{ also: [{ city: town }] }, 'also is not a list of places'],
    [{ dropped: { fields: ['city'] } }, 'dropped names what no page can take back'],
  ] as const) same(await refused(over), `invalid: ${reason}`, reason);
  same((await all()).length, 0, 'nothing of it is stored');
}

/** The rows that the release before wrote while this one was rolled out. */
async function migration() {
  await section('the migration (#345)');
  await write(listing(1), listing(3, { ...on(D2), city: away }));
  await write(listing(2, { venue: 'TBD' }));
  await write(found(head), found(guest, { city: third }));
  const before = await prisma.concertSource.findMany({ where: { concert: ours }, orderBy: { sourceId: 'asc' } });
  await prisma.concertSource.updateMany({ where: { sourceId: { in: [cm(1), cm(3)] } }, data: { said: null, firstSeenAt: null } });
  await prisma.concertSource.updateMany({ where: { sourceId: { in: [cm(1), cm(2), cm(3)] } }, data: { leads: false } });
  await prisma.concertSource.update({ where: { sourceId: cm(2) }, data: { leads: true } });
  const sql = readFileSync(path.join(__dirname, '../prisma/migrations/20270116000000_pages_of_a_source/migration.sql'), 'utf8');
  for (let i = 0; i < 2; i++) for (const statement of sql.replace(/^--.*$/gm, '').split(/;\n/).filter((s) => s.trim())) await prisma.$executeRawUnsafe(statement);
  const after = await prisma.concertSource.findMany({ where: { concert: ours }, orderBy: { sourceId: 'asc' } });
  same(after.map((s) => [row(s.sourceId), s.leads]), before.map((s) => [row(s.sourceId), s.leads]), 'the listing whose address the concert has is marked again, and those of a search are as they were');
  same(after.map((s) => readSaid(s.said)?.venue ?? null), before.map((s) => readSaid(s.said)?.venue ?? null), 'and says what the concert says');
  const created = new Map((await all()).map((c) => [c.id, c.createdAt]));
  same(after.map((s, i) => s.firstSeenAt === before[i].firstSeenAt || (s.sourceId === cm(3) && s.firstSeenAt === created.get(s.concertId)) || (s.sourceId === cm(1) && s.firstSeenAt === null)), after.map(() => true), 'since when, where the concert has only this one');
}

async function main() {
  await cleanup(); // of a run that was cut off
  const stamps = { createdAt: 1, updatedAt: 1 };
  const { id: countryId } = await prisma.country.findUniqueOrThrow({ where: { code: 'de' } });
  // 300 km apart: no two of them are one place. But the last one is 22 km from the first
  for (const [originalCity, latitude] of [[town, 48], [away, 51], [third, 54], [nearby, 48.2]] as const) {
    const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: normalizeCity(originalCity), countryId, ...stamps } });
    await prisma.cityMapping.create({ data: { originalCity, cityNormalizedId, countryId, latitude, longitude: 10, source: 'manual', ...stamps } });
  }
  try {
    for (const part of [which, gaps, goneAndBack, moves, rejected, migration]) await part();
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
