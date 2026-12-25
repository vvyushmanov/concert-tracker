/**
 * Integration test for the ingest's writer, everything through writePage() (lib/ingest/page.ts): which
 * concert a listing belongs to (#33, #89, #135), what each source says (#345), what a record may overwrite (#68), line-ups (#57),
 * rejections (#60, #81, #92), countries (#32), cities, the log (#93) and another writer in between (#68).
 * Needs a test database (tools/test-db.sh):
 *   npx tsx tests/ingest-page.test.ts
 */
import './require-test-db';
import { readFileSync } from 'fs';
import path from 'path';
import { PrismaClient, type Prisma } from '@prisma/client';
import { writePage } from '@/lib/ingest/page';
import { resolveCountry } from '@/lib/countryNames';
import { normalizeCity } from '@/lib/ingest/city';
import { MAX_CHARS } from '@/lib/ingest/record';
import { readSaid, saidBy } from '@/lib/ingest/said';
import { prisma } from '@/lib/prisma';
import { tell } from '@/lib/tell';
import { normalizeTicketLinks } from '@/lib/ticketLinks';

const P = '__test_ip_';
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
const section = (title: string) => console.log(`— ${title} —`);

// Listing numbers far above anything real. X, Y and Z were posted weeks after A to J.
const N: Record<string, number> = Object.fromEntries([...'ABCDEFGHIJ'].map((k, i) => [k, 9_000_000 + i]));
Object.assign(N, { X: 9_005_000, Y: 9_005_001, Z: 9_005_002 });
const link = (slug: string, number: number) => `https://en.concerts-metal.com/concert_-_${P}${slug}-${number}.html`;
const url = (slug: string, key: string) => link(slug, N[key]);
const day = (text: string) => Date.parse(`${text}T00:00:00Z`) / 1000;
const nowSec = () => Math.floor(Date.now() / 1000);

const [hall, club, arena, head, sup, other, band, fest, third] =
  ['Hall', 'Club', 'Arena', 'Headliner', 'Support', 'OtherSupport', 'Band', 'Fest head', 'Third'].map((n) => P + n);
const [town, elsewhere] = [P + 'City', P + 'Other city'];

type Rec = Record<string, unknown>;
const data = (eventUrl: string, over: Rec = {}): Rec => ({
  event_url: eventUrl, event_name: P + 'Event', date_start: '2027-05-20', date_end: '2027-05-20', venue: P + 'Venue',
  city: town, country: 'Germany', performers: [head, sup], ticket_links: [], ...over,
});

interface Line { level: 'log' | 'warn' | 'error'; text: string; args: unknown[] }
/** Runs `work` with the console caught. */
async function quietly<T>(work: () => Promise<T>) {
  const real = { log: console.log, warn: console.warn, error: console.error };
  const lines: Line[] = [];
  for (const level of ['log', 'warn', 'error'] as const) console[level] = (...args: unknown[]) => void lines.push({ level, text: args.map(String).join(' '), args });
  try {
    return { result: await work(), lines };
  } finally {
    Object.assign(console, real);
  }
}
const write = async (records: unknown[], observedAt = nowSec()) => {
  const { result, lines } = await quietly(() => writePage(records, { observedAt, tag: '[t]' }));
  await toldAlike();
  return { ...result, lines, said: lines.map((l) => l.text.replace('[t] ', '')) };
};
/** tell() (#345) makes the same out of what the listings say as the writer has just stored. What it doesn't: `unlike`. */
let compared = 0;
const unlike: unknown[] = [];
async function toldAlike() {
  for (const c of await concerts()) {
    const saids = c.sources.map((s) => ({ ...s, says: readSaid(s.said) }));
    if (saids.length === 0 || !saids.every((s) => s.says && s.sourceId.startsWith('cm:'))) continue;
    const { told } = tell(await Promise.all(saids.map(async (s) => ({
      ...s, said: saidBy(s.says!), city: await prisma.cityMapping.findFirstOrThrow({ where: { originalCity: s.says!.city, countryObj: { code: resolveCountry(s.says!.country)!.code } } }),
    }))))!;
    compared++;
    const links = (stored: string) => JSON.stringify(normalizeTicketLinks(stored, c.eventUrl));
    const is = { ...told, eventName: c.eventName && told.eventName, ticketLinks: links(told.ticketLinks) }; // the headliner's name for one without a name: no concert of the crawl has none
    const was = { ...c, ticketLinks: links(c.ticketLinks) };
    for (const field of Object.keys(told) as (keyof typeof told)[]) if (is[field] !== was[field]) unlike.push([field, was[field], is[field]]);
  }
}
/** One record that has to be stored. */
const up = async (record: Rec, observedAt?: number) => {
  const done = await write([record], observedAt);
  if (done.rejected.length) check(false, `not written: ${done.rejected[0].reason}`);
  return done;
};

const ours = { eventUrl: { contains: P } } satisfies Prisma.ConcertWhereInput;
const concerts = () => prisma.concert.findMany({ where: ours, orderBy: { id: 'asc' }, include: { sources: true, artists: { include: { artist: true } }, cityMapping: true } });
type Concert = Awaited<ReturnType<typeof concerts>>[number];
const one = async () => (await concerts())[0];
const sourceCount = () => prisma.concertSource.count({ where: ours });
const names = (c: Concert) => c.artists.map((a) => a.artist.name).sort();
/** name → is it the headliner */
const linksOf = (c: Concert) => Object.fromEntries(c.artists.map((a) => [a.artist.name, a.isPrimary]).sort());
/** Everything stored was last seen a day earlier. */
const nextDay = () => prisma.concertSource.updateMany({ where: ours, data: { lastSeenAt: { decrement: DAY } } });
const seenAt = (key: string, lastSeenAt: number) => prisma.concertSource.update({ where: { sourceId: `cm:${N[key]}` }, data: { lastSeenAt } });
const seenLastWeek = (key: string) => seenAt(key, nowSec() - 8 * DAY);

let countries: number[] = [];
async function cleanup() {
  await prisma.concert.deleteMany({ where: ours });
  await prisma.concertSource.deleteMany({ where: ours });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
}
async function cleanupAll() {
  await cleanup();
  await prisma.cityMapping.deleteMany({ where: { OR: [{ originalCity: { startsWith: P } }, { cityNormalized: { normalizedCity: { startsWith: normalizeCity(P) } } }] } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: normalizeCity(P) } } });
  if (countries.length) await prisma.country.deleteMany({ where: { id: { notIn: countries } } });
}
const fresh = async (title: string) => {
  await cleanup();
  section(title);
};
const userRows = async () => [await prisma.userConcert.count(), await prisma.userArtist.count()];

/** One concert with this venue, URL and number of listings. */
async function isOne(eventUrl: string, venue: string, sources: number, what: string) {
  same([(await concerts()).map((c) => [c.venue, c.eventUrl]), await sourceCount()], [[[venue, eventUrl]], sources], what);
}
/** Every listing on the source, a crawl a day, page order and the other way round. */
async function crawls(listings: Rec[], times = 2) {
  for (let i = 0; i < times; i++) {
    await nextDay();
    for (const d of i % 2 === 0 ? listings : [...listings].reverse()) await up(d);
  }
}

async function identity() {
  await fresh('1-5: rename, repost, crawl order (#33)');
  await up(data(url('old', 'A')));
  const first = (await one()).id;
  await up(data(url('new', 'A'), { date_start: '2027-06-01', date_end: '2027-06-01', city: elsewhere, country: 'France' }));
  same((await concerts()).map((c) => [c.id, c.eventUrl, c.dateStart, c.cityMapping.originalCity]),
    [[first, url('new', 'A'), day('2027-06-01'), elsewhere]], 'a rename: the same row with the new URL, date and city');
  await up(data(url('renamed', 'A'), { date_start: '2027-06-01', date_end: '2027-06-01', city: elsewhere, country: 'France' }));
  await isOne(url('renamed', 'A'), P + 'Venue', 1, 'a slug-only rename persists');

  await cleanup();
  await up(data(url('x', 'A')));
  await up(data(url('x', 'B')));
  await isOne(url('x', 'A'), P + 'Venue', 2, 'another number: the same concert, the primary URL stays');
  await up(data(url('x', 'B'), { date_start: '2027-07-07', date_end: '2027-07-07', venue: P + 'Elsewhere' }));
  same([(await concerts()).length, (await one()).venue, (await one()).dateStart], [1, P + 'Venue', day('2027-05-20')], "the repost changes: the primary's content stays");
  for (const k of 'BAABBA') await up(data(url('x', k)));
  await isOne(url('x', 'A'), P + 'Venue', 2, 'crawl order A,B or B,A: stable');

  await fresh('6-8: other hosts, other line-ups, other spellings');
  const elsewhereToo = await write([data(`https://other.example/${P}one`)]);
  same([elsewhereToo.rejected.map((r) => [r.reason, r.kind]), (await concerts()).length], [[['event_url names no listing', 'invalid']], 0], 'an address without a number: nothing would find it again, so it is not stored');
  for (const [second, expected, what] of [
    [[head, sup, other], [head, sup, other], 'a fuller lineup is taken'],
    [[head], [head, sup], 'a shorter one is not'],
    [[head, other], [head, other], 'of two different ones the later'],
  ] as const) {
    await cleanup();
    await up(data(url('x', 'A')));
    await up(data(url('x', 'B'), { performers: second }));
    same((await concerts()).map((c) => JSON.parse(c.performers)), [expected], `same day, venue, headliner: ${what}`);
  }
  await cleanup();
  await up(data(url('x', 'A')));
  await up(data(url('x', 'B'), { performers: [other, head] }));
  same((await concerts()).length, 2, 'another headliner: two concerts');
  await cleanup();
  await up(data(url('x', 'A'), { venue: P + 'Zenith' }));
  await up(data(url('x', 'B'), { venue: P + 'ZÉNITH ' }));
  await isOne(url('x', 'A'), P + 'Zenith', 2, 'the venue differs only in case and accents: one concert, as it was');

  await fresh('9-10: which listing the concert follows');
  await up(data(url('x', 'A')));
  await up(data(url('x', 'B')));
  await up(data(url('x', 'B'), { venue: P + 'Nope' }));
  same((await one()).venue, P + 'Venue', 'a fresh primary: a second listing changes nothing');
  await seenLastWeek('A');
  await up(data(url('x', 'B'), { venue: P + 'NewVenue' }));
  await isOne(url('x', 'B'), P + 'NewVenue', 2, 'a stale primary: the other listing takes over, eventUrl with it');

  await fresh('11, 13, 14: rows from before');
  const city = (await up(data(url('seed', 'J'))), await one());
  await cleanup();
  const stored = (eventUrl: string, over: Partial<Prisma.ConcertUncheckedCreateInput>) => prisma.concert.create({
    data: { eventName: P + 'Event', eventUrl, dateStart: day('2027-05-20'), dateEnd: day('2027-05-20'), venue: 'TBD', cityMappingId: city.cityMappingId,
      countryId: city.countryId, performers: '[]', ticketLinks: '[]', createdAt: nowSec() - 9 * DAY, updatedAt: nowSec(), ...over },
  });
  const old = await stored(url('x', 'C'), {});
  await up(data(url('x', 'C'), { venue: 'TBD' }));
  same([(await concerts()).map((c) => [c.id === old.id, c.sources.length]), await sourceCount()], [[[true, 0], [false, 1]], 1], 'no concert is found by its address alone (#345)');
  await cleanup();
  const today = Math.floor(nowSec() / DAY) * DAY;
  await stored(url('x', 'A'), { dateStart: today, dateEnd: today, venue: P + 'Venue', performers: JSON.stringify([head, sup]), createdAt: nowSec() });
  const todayKey = new Date(today * 1000).toISOString().slice(0, 10);
  await up(data(url('x', 'B'), { date_start: todayKey, date_end: todayKey }));
  same((await concerts()).length, 2, 'a row dated on its own ingest day is not a repost target');

  await fresh('12: a second listing and the links');
  const [xa, xb] = [P + 'ArtistX', P + 'ArtistY'];
  await up(data(url('x', 'A'), { performers: [xa] }));
  await up(data(url('x', 'B'), { performers: [xa] }));
  await up(data(url('x', 'B'), { performers: [xb] }));
  same((await concerts()).length, 1, 'one concert while it has only just said something else');
  await nextDay();
  await up(data(url('x', 'A'), { performers: [xa] }));
  await up(data(url('x', 'B'), { performers: [xb] }));
  same([(await concerts()).map((c) => [JSON.parse(c.performers), names(c)]), await sourceCount()], [[[[xa], [xa]], [[xb], [xb]]], 2],
    'the first still names somebody else: the second is a concert of its own (#135)');
  await cleanup();
  await up(data(url('x', 'A'), { performers: [xa, xb] }));
  await up(data(url('x', 'B'), { performers: [xa, xb] }));
  await prisma.artistConcert.deleteMany({ where: { artist: { name: xb } } });
  await up(data(url('x', 'B'), { performers: [xa, xb.toUpperCase()] }));
  same(linksOf(await one()), { [xa]: true, [xb]: false }, 'a second listing links who is on the bill, never as the headliner');
}

/** What each source says is kept with it (#345). */
async function sources() {
  await fresh('what each listing says, and which one the concert follows (#345)');
  const saids = async () => (await prisma.concertSource.findMany({ where: ours, orderBy: { sourceId: 'asc' } })).map((s) => ({ ...s, says: JSON.parse(s.said!) as Rec }));
  const seen = nowSec() - 3600;
  await up(data(url('x', 'A'), { venue: 'TBD', postal_code: '10115', image_url: ' ' }), seen);
  let [a, b] = await saids();
  same(a.says, { event_name: P + 'Event', date_start: '2027-05-20', date_end: '2027-05-20', venue: 'TBD', city: town, country: 'Germany', postal_code: '10115',
    performers: [head, sup], image_url: null, organizer: null, organizer_url: null, ticket_links: [] }, 'as the page says it, null where it says nothing');
  same([a.leads, a.firstSeenAt, a.lastSeenAt, a.goneAt], [true, seen, seen, null], 'it leads, and since when it is there');
  await up(data(url('x', 'B'), { event_name: null, venue: hall, ticket_links: null }), seen + 60);
  [a, b] = await saids();
  same([a.leads, b.leads, a.says.venue, b.says.venue, b.says.event_name, b.says.ticket_links], [false, true, 'TBD', hall, null, null],
    'the one with the venue leads; what the concert shows from the other one is not what it said');
  same([(await one()).venue, (await one()).eventName, (await one()).ticketLinks], [hall, P + 'Event', '[]'], 'the concert has both');
  await prisma.concertSource.updateMany({ where: ours, data: { goneAt: 5 } });
  await up(data(url('x', 'A'), { venue: null, postal_code: null, event_name: P + 'Renamed' }));
  [a, b] = await saids();
  same([a.says.venue, a.says.postal_code, a.says.event_name, a.firstSeenAt, a.goneAt, b.goneAt], ['TBD', '10115', P + 'Renamed', seen, null, 5],
    'what it leaves out stays as it said it before, it is as old as it was, and not gone');
  await up(data(url('x', 'A'), { venue: null, city: elsewhere }));
  same((await saids())[0].says.venue, null, 'but no hall of another city');
  await prisma.concertSource.updateMany({ where: ours, data: { said: null, leads: false } });
  await up(data(url('x', 'B'), { venue: hall }));
  same((await saids()).map((s) => [s.said !== null && s.says.venue, s.leads]), [[false, false], [hall, true]], 'a row of the release before gets it the next time the listing is met');

  await fresh('rows from before (#345): the migration fills in what the writer would have');
  await up(data(url('x', 'A'), { venue: 'TBD', image_url: 'https://img.example/"1".jpg', ticket_links: [{ vendor: 'Shop', url: 'https://t.example/1', price: '45 EUR' }] }), seen);
  await up(data(url('x', 'B'), { performers: [head, P + 'Mötley "X"', P + 'Кино'], organizer: 'O\\B' }), seen + 60);
  await up(data(url('alone', 'X'), { event_name: null, venue: null, date_start: '2027-06-01', date_end: '2027-06-03' }), seen);
  const byWriter = await saids();
  await prisma.concertSource.updateMany({ where: ours, data: { said: null, leads: false, firstSeenAt: null } });
  const created = (await concerts()).map((c) => c.createdAt);
  const migration = readFileSync(path.join(__dirname, '../prisma/migrations/20270114000000_what_sources_say/migration.sql'), 'utf8');
  // All of it: it has run on this database, and one that failed halfway is run again
  for (const statement of migration.replace(/^--.*$/gm, '').split(/;\n/).filter((s) => s.trim())) await prisma.$executeRawUnsafe(statement);
  same((await prisma.concertSource.findMany({ where: ours, orderBy: { sourceId: 'asc' } })).map((s) => [s.sourceId, JSON.parse(s.said ?? 'null'), s.leads, s.firstSeenAt]), [
    [`cm:${N.A}`, null, false, null],
    // The one the concert follows is given what the concert shows, so also what only the other listing said
    [`cm:${N.B}`, { ...byWriter[1].says, image_url: byWriter[0].says.image_url }, true, null],
    [`cm:${N.X}`, byWriter[2].says, true, created[1]],
  ], 'the one that leads, and since when where it is the only one');

  await fresh('a page of another kind: one address, many dates (#345)');
  await up(data(url('seed', 'J')));
  const { cityMappingId, countryId } = await one();
  await cleanup();
  const tour = `https://band.example/${P}tour`;
  const dates = ['2027-05-20', '2027-05-21', '2027-05-22'];
  const stored: number[] = [];
  for (const [i, date] of dates.entries()) {
    stored.push((await prisma.concert.create({ data: {
      eventName: P + 'Event', eventUrl: tour, dateStart: day(date), dateEnd: day(date), venue: i === 2 ? hall : P + 'Venue', cityMappingId, countryId, performers: JSON.stringify([head]), ticketLinks: '[]',
      createdAt: 0, updatedAt: 0, sources: { create: { sourceId: `web:1:${day(date)}`, eventUrl: tour, leads: true, lastSeenAt: nowSec() } },
    } })).id);
  }
  const on = (date: string, over: Rec = {}) => ({ date_start: date, date_end: date, ...over });
  await up(data(url('x', 'A'), on(dates[1])));
  await up(data(url('x', 'B'), on(dates[2], { performers: [head] })));
  const now = async () => (await concerts()).map((c) => [c.id, c.eventUrl, c.venue, c.sources.map((s) => s.sourceId).sort()]);
  const web = (i: number) => `web:1:${day(dates[i])}`;
  same((await now()).slice(0, 2), [[stored[0], tour, P + 'Venue', [web(0)]], [stored[1], url('x', 'A'), P + 'Venue', [`cm:${N.A}`, web(1)]]],
    'a listing joins the date it is about and says the rest; the others stay');
  same((await concerts()).length, 4, 'another hall may be another show');
  same((await prisma.concertSource.findMany({ where: { concertId: stored[1] }, orderBy: { sourceId: 'asc' } })).map((s) => s.leads), [true, true], 'each leads its kind');
  await nextDay();
  await up(data(url('x', 'A'), on(dates[1], { performers: [head, sup] })));
  same([(await concerts()).length, names((await concerts())[1])], [4, [head, sup]], 'and so on the next day');
  // A band's own evening at a festival (#135), and one that names fewer of the bill
  await cleanup();
  const bill = [P + 'Fest', head, sup];
  const fest = (await prisma.concert.create({ data: {
    eventName: P + 'Fest', eventUrl: tour, dateStart: day(dates[0]), dateEnd: day(dates[0]), venue: hall, cityMappingId, countryId, performers: JSON.stringify(bill), ticketLinks: '[]',
    createdAt: 0, updatedAt: 0, sources: { create: { sourceId: web(0), eventUrl: tour, leads: true, lastSeenAt: nowSec() } },
    artists: { create: bill.map((name) => ({ createdAt: 0, updatedAt: 0, artist: { create: { name, createdAt: 0, updatedAt: 0 } } })) },
  } })).id;
  for (const performers of [[head], [head], [P + 'Fest', head]]) await up(data(url('x', 'A'), on(dates[0], { performers, venue: hall })));
  same([(await one()).id, (await one()).eventUrl, names(await one())], [fest, tour, bill], 'a listing that names fewer people takes nobody off the bill, on the next crawl neither');
  await prisma.concertSource.updateMany({ where: { sourceId: web(0) }, data: { lastSeenAt: { decrement: 8 * DAY } } });
  await up(data(url('x', 'A'), on(dates[0], { performers: [head], venue: hall })));
  same(names(await one()), bill, 'nor when the page was not seen for a week');
  await up(data(url('x', 'A'), on(dates[1], { performers: [head], venue: hall })));
  same([(await one()).id, (await one()).dateStart], [fest, day(dates[1])], 'but it says the day of one whose page was not seen for a week');
}

async function venues() {
  for (const unknown of ['TBD', 'tbc', 'T.B.A.', 'Venue TBA', 'To be announced', '', null]) {
    await fresh(`15: the venue was unknown (${JSON.stringify(unknown)}), then posted again with one (#89)`);
    const nowhere = data(url('nowhere', 'A'), { venue: unknown, performers: [head] });
    await up(nowhere);
    const first = (await one()).id;
    const known = data(url('hall', 'B'), { venue: hall, performers: [head, sup] });
    await up(known);
    await isOne(url('hall', 'B'), hall, 2, 'one concert at the venue');
    same([(await one()).id, linksOf(await one())], [first, { [head]: true, [sup]: false }], 'the first row, with the lineup of who knows more');
    await crawls([nowhere, known]);
    await isOne(url('hall', 'B'), hall, 2, 'later crawls change nothing');
  }

  await fresh('16: the listing without a venue comes second');
  let known = data(url('hall', 'A'), { venue: hall });
  let nowhere = data(url('nowhere', 'X'), { venue: 'TBD' });
  await crawls([known, nowhere]);
  await isOne(url('hall', 'A'), hall, 2, 'one concert, the venue stays');
  await seenLastWeek('A');
  for (let i = 0; i < 3; i++) await up(nowhere);
  await isOne(url('hall', 'A'), hall, 2, 'also once the first listing is gone');
  await up(data(url('nowhere', 'X'), { venue: club }));
  await isOne(url('nowhere', 'X'), club, 2, 'until the second one names a venue');
  await cleanup();
  await crawls([known, nowhere]);
  const later = data(url('nowhere', 'X'), { venue: 'TBD', date_start: '2027-09-09', date_end: '2027-09-09' });
  await up(later);
  await isOne(url('hall', 'A'), hall, 2, 'the second names another day: nothing changes while the first is up');
  await seenLastWeek('A');
  await up(later);
  await isOne(url('nowhere', 'X'), 'TBD', 2, 'then it is postponed, without the old venue');
  same((await one()).dateStart, day('2027-09-09'), 'the new day is stored');
  await cleanup();
  await up(data(url('hall', 'A'), { venue: hall }));
  await up(data(url('hall', 'A'), { venue: 'TBD' }));
  await isOne(url('hall', 'A'), 'TBD', 1, 'the only listing takes its venue back');
  await cleanup();
  nowhere = data(url('nowhere', 'A'), { venue: 'TBD' });
  await crawls([nowhere, data(url('hall', 'B'), { venue: hall })]);
  await crawls([nowhere, data(url('hall', 'B'), { venue: 'TBD' })]);
  await isOne(url('hall', 'B'), 'TBD', 2, 'so does the one of two that named it');

  await fresh('17: both without a venue, then one learns it');
  const [a, b] = [data(url('a', 'A'), { venue: 'TBD' }), data(url('b', 'B'), { venue: 'TBC' })];
  await crawls([a, b]);
  await isOne(url('a', 'A'), 'TBD', 2, 'one concert');
  await crawls([a, data(url('b', 'B'), { venue: hall })]);
  await isOne(url('b', 'B'), hall, 2, 'the venue comes from the listing that has it');

  await fresh('18: a move, posted again weeks later (#89)');
  const [before, after] = [data(url('hall', 'A'), { venue: hall }), data(url('club', 'X'), { venue: club })];
  await crawls([before, after], 4);
  await isOne(url('club', 'X'), club, 2, 'one concert at the new venue, crawl after crawl');
  await prisma.concertSource.updateMany({ where: ours, data: { lastSeenAt: nowSec() - 8 * DAY } });
  await crawls([before, after]);
  await isOne(url('club', 'X'), club, 2, 'also after a break in the crawls, the old listing first');
  await cleanup();
  await crawls([after, before]);
  await isOne(url('club', 'X'), club, 2, 'also when the later listing is met first');
  for (const firstSaid of ['TBD', hall]) {
    await cleanup();
    await crawls([before, data(url('club', 'X'), { venue: firstSaid })]);
    await isOne(url('hall', 'A'), hall, 2, `the later listing says ${firstSaid} at first`);
    await crawls([before, after], 3);
    await isOne(url('hall', 'A'), hall, 2, 'another venue later: nothing changes while the first is up');
    await seenLastWeek('A');
    await up(after);
    await isOne(url('club', 'X'), club, 2, 'then it moves');
  }
  await cleanup();
  await crawls([before, data(url('hall2', 'X'), { venue: hall })]);
  await crawls([data(url('hall', 'A'), { venue: club }), data(url('hall2', 'X'), { venue: hall })], 3);
  await isOne(url('hall', 'A'), club, 2, 'the first listing is edited: a repost with the old venue changes nothing');

  await fresh('19: two shows on one day, posted together');
  const [early, late] = [data(url('hall', 'A'), { venue: hall }), data(url('club', 'B'), { venue: club })];
  const venuesNow = async () => (await concerts()).map((c) => [c.venue, c.sources.map((s) => s.eventUrl).sort()]).sort();
  await crawls([early, late]);
  same((await concerts()).map((c) => c.venue).sort(), [club, hall], 'two concerts');
  await crawls([early, late, data(url('club2', 'Y'), { venue: club }), data(url('hall2', 'Z'), { venue: hall })]);
  same(await venuesNow(), [[club, [url('club', 'B'), url('club2', 'Y')].sort()], [hall, [url('hall', 'A'), url('hall2', 'Z')].sort()]],
    'each posted again: to the concert at its own venue');
  await up(data(url('arena', 'X'), { venue: arena }));
  same((await concerts()).length, 3, 'a third venue: which one moved is unknown, so a third concert');
  await cleanup();
  await crawls([early, late]);
  await crawls([early, late, data(url('again', 'X'), { venue: 'TBD' })]);
  await crawls([early, late, data(url('again', 'X'), { venue: club })]);
  same((await concerts()).map((c) => [c.venue, c.eventUrl]).sort(), [[club, url('club', 'B')], [hall, url('hall', 'A')]],
    'a repost that names its venue late overwrites neither');

  await fresh('20: what else must be the same');
  await up(data(url('hall', 'A'), { venue: 'TBD' }));
  await up(data(url('x', 'X'), { venue: hall, date_start: '2027-05-21', date_end: '2027-05-21' }));
  await up(data(url('y', 'Y'), { venue: hall, date_end: '2027-05-22' }));
  await up(data(url('z', 'Z'), { venue: hall, city: elsewhere, country: 'France' }));
  same((await concerts()).length, 4, 'the day, the last day, the city');
}

/** Everything a crawl could change. */
const state = async () => JSON.stringify((await concerts()).map((c) => [c.id, c.eventName, c.eventUrl, c.venue, c.performers, c.organizer, linksOf(c), c.sources.map((s) => s.sourceId).sort()]));
const permutations = <T,>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => permutations(list.filter((_, j) => j !== i)).map((rest) => [x, ...rest])));
const listing = (key: string, name: string, performers: string[], venue: string = hall, over: Rec = {}) =>
  data(url(name, key), { event_name: P + name, performers, venue, ...over });
/** In every order: the expected concerts after one crawl, and each later one changes nothing. expected: the listing it says everything of, and how many it has. */
async function settles(listings: Rec[], expected: [Rec, number][], what: string) {
  const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
  for (const order of permutations(listings)) {
    await cleanup();
    await crawls(order, 1);
    const first = await state();
    const got = (await concerts()).map((c) => [c.eventUrl, c.eventName, c.venue, JSON.parse(c.performers), c.organizer,
      names(c), c.artists.filter((a) => a.isPrimary).map((a) => a.artist.name), c.sources.length]);
    const want = expected.map(([d, n]) => {
      const p = d.performers as string[];
      return [d.event_url, d.event_name, d.venue, p, d.organizer ?? null, [...p].sort(), p.slice(0, 1), n];
    });
    const keys = order.map((d) => Object.keys(N).find((k) => (d.event_url as string).includes(`-${N[k]}.`))).join(' ');
    same(sorted(got), sorted(want), `${what}, ${keys}`);
    const stays: boolean[] = [];
    for (const again of [[...order].reverse(), order]) {
      await crawls(again, 1);
      stays.push((await state()) === first);
    }
    same(stays, [true, true], '    and stays so, crawl after crawl');
  }
}

async function bills() {
  const festival = [fest, third, band];
  const weekend = { date_start: '2027-05-20', date_end: '2027-05-22' };
  const organizer = { organizer: 'The band' };

  section('22: one show under different headliners: the fuller bill keeps name and headliner (#135)');
  const own = listing('A', 'own', [band], hall, organizer);
  for (const [what, few, all] of [
    ["a band's own evening at a festival", own, listing('B', 'fest', festival)],
    ['the festival was posted first', listing('B', 'own', [band]), listing('A', 'fest', festival)],
    ['the same over a weekend', listing('A', 'own', [band], hall, weekend), listing('B', 'fest', festival, hall, weekend)],
    ['eleven of twenty-two', listing('A', 'few', [band, third]), listing('B', 'all', [fest, band, third, sup])],
    ['the same two in another order: the later one', listing('A', 'ab', [band, fest]), listing('B', 'ba', [fest, band])],
    ["the band doesn't know the venue yet", listing('A', 'own', [band], 'TBD'), listing('B', 'fest', festival)],
    ['nobody knows the venue', listing('A', 'own', [band], 'TBD'), listing('B', 'fest', festival, 'TBC')],
    ['the bill was posted weeks later, elsewhere', listing('A', 'own', [band], club), listing('X', 'fest', festival)],
  ] as const) await settles([few, all], [[all, 2]], what);

  section('23: two shows with a band in common');
  const spirit = listing('A', 'spirit', [head, band, sup], hall, weekend);
  for (const [what, a, b] of [
    ['two festivals', spirit, listing('X', 'rewind', [fest, third, band], club, weekend)],
    ['one of them has announced only that band', listing('A', 'spirit', [band], hall, weekend), listing('X', 'rewind', festival, club, weekend)],
    ['... and has no venue yet', listing('A', 'spirit', [band], 'TBD', weekend), listing('X', 'rewind', festival, hall, weekend)],
    ['at one venue', listing('A', 'early', [head, band]), listing('B', 'late', [fest, band])],
    ["the band's own show elsewhere, posted together", listing('A', 'own', [band], club), listing('B', 'fest', festival)],
    ["the band's own show elsewhere, posted after the festival", listing('A', 'fest', festival), listing('X', 'own', [band], club)],
    ["the festival doesn't know its venue, the band does", listing('A', 'own', [band]), listing('B', 'fest', festival, 'TBD')],
    ['another day', listing('A', 'own', [band]), listing('B', 'fest', festival, hall, weekend)],
  ] as const) await settles([a, b], [[a, 1], [b, 1]], what);

  section('24: three listings, in every order');
  const everybody = listing('C', 'everybody', [fest, band, third, sup]);
  await settles([listing('A', 'eleven', [band, third]), listing('B', 'unsure', [band, third], 'TBD'), everybody], [[everybody, 3]],
    'a short bill, the same without a venue, the full one');

  const full = listing('B', 'fest', festival);
  for (const ownVenue of [hall, club]) {
    await fresh(`25: the festival's listing is gone, and comes back (own venue ${ownVenue})`);
    const own_: Rec = { ...own, venue: ownVenue };
    const full_: Rec = { ...full, event_url: url('fest', 'X') };
    await crawls([own_, full_]);
    const kept = (await one()).id;
    await crawls([own_]);
    await isOne(full_.event_url as string, hall, 2, 'nothing changes for a week');
    await seenLastWeek('X');
    await crawls([own_]);
    await isOne(own_.event_url as string, ownVenue, 2, "then it is the band's own evening");
    await crawls([own_, full_]);
    await isOne(full_.event_url as string, hall, 2, 'and the festival again once it is back');
    same((await one()).id, kept, 'the same concert all along');
  }

  await fresh('26-27: the festival takes its venue back, or had announced only that band');
  await crawls([own, full]);
  await crawls([own, { ...full, venue: 'TBD' }]);
  await isOne(full.event_url as string, 'TBD', 2, "the band's listing names one: still the festival, with everybody");
  await cleanup();
  await crawls([own, { ...full, performers: [band] }]);
  await isOne(own.event_url as string, hall, 2, "the band's own listing says the same: it stays");
  await crawls([own, full], 1);
  await isOne(full.event_url as string, hall, 2, 'then the bill grows: the concert is the festival');
  let steady = await state();
  await crawls([own, full]);
  same(await state(), steady, 'and stays so');

  await fresh("28: the band leaves the festival's bill, its own listing stays");
  await crawls([own, full]);
  const kept = (await one()).id;
  const without = { ...full, performers: [fest, third] };
  await crawls([own, without], 1);
  await crawls([own, without]);
  steady = await state();
  same((await concerts()).map((c) => [c.id === kept, c.eventUrl, names(c), c.sources.length]),
    [[true, full.event_url, [fest, third], 1], [false, own.event_url, [band], 1]], "two concerts: the band's followers still find it");
  await crawls([own, without]);
  same(await state(), steady, 'and stays so');
  await up({ ...own, performers: [third] }, nowSec() - 3600);
  same(await state(), steady, 'a replay of an older page moves nothing');

  /** The listings change on one day, and the crawl may reach either first; settled a day later. */
  async function turnsInto(beforeIt: Rec[], afterIt: Rec[], expected: [Rec, number][], what: string) {
    for (const order of [[0, 1], [1, 0]]) {
      await cleanup();
      await crawls(beforeIt);
      const first = (await one()).id;
      const changed = order.map((i) => afterIt[i]);
      await crawls(changed, 1);
      const atOnce = (await concerts()).length;
      await crawls(changed, 1);
      const settled = await state();
      same((await concerts()).map((c) => [c.eventUrl, c.dateStart, JSON.parse(c.performers), names(c), c.sources.length]),
        expected.map(([d, n]) => [d.event_url, day(d.date_start as string), d.performers, [...(d.performers as string[])].sort(), n]), `${what}, ${order.join('')}`);
      check((await one()).id === first && atOnce <= expected.length, '    the same row, never more concerts than that');
      await crawls(changed);
      await crawls([...changed].reverse());
      same(await state(), settled, '    and stays so');
    }
  }
  const renamedTo = P + 'New name';
  section('29: a change reaches both listings: nothing is split');
  const pair = [listing('A', 'one', [head, sup]), listing('B', 'two', [head, sup])];
  let renamed: Rec[] = pair.map((d) => ({ ...d, performers: [renamedTo, sup] }));
  await turnsInto(pair, renamed, [[renamed[0], 2]], 'the headliner of both is written in another way');
  renamed = [{ ...own, performers: [renamedTo] }, { ...full, performers: [fest, third, renamedTo] }];
  await turnsInto([own, full], renamed, [[renamed[1], 2]], 'the band is, on its own evening and at the festival');
  const moved: Rec[] = [own, full].map((d) => ({ ...d, date_start: '2027-06-01', date_end: '2027-06-01' }));
  await turnsInto([own, full], moved, [[moved[1], 2]], 'another day');
  await cleanup();
  await crawls([own, full]);
  // The last crawl was interrupted between the two, and went on five hours later
  await prisma.concertSource.update({ where: { sourceId: `cm:${N.A}` }, data: { lastSeenAt: { decrement: 5 * 3600 } } });
  await crawls(renamed);
  await isOne(renamed[1].event_url as string, hall, 2, 'the last crawl had seen them five hours apart');

  section('30: one listing says more, or something else');
  const more: Rec = { ...own, performers: [band, renamedTo] };
  await turnsInto([own, full], [more, full], [[full, 1], [more, 1]], 'the band brings somebody to an evening of its own');
  await turnsInto([own, full], [moved[0], full], [[full, 2]], 'another day: one of the two is late with it');
  await turnsInto([own, full], [own, moved[1]], [[moved[1], 2]], "the festival's day, before the band's listing has it");
  const [ab, ba] = [listing('A', 'ab', [band, fest]), listing('B', 'ba', [fest, band])];
  const grown = { ...ab, performers: [band, fest, third] };
  await turnsInto([ab, ba], [grown, ba], [[grown, 2]], 'the first of two listings of one bill gets a third band');
  const both = { ...ba, performers: [fest, band, third] };
  await turnsInto([ab, ba], [grown, both], [[both, 2]], 'both get it: still the later one');
  await cleanup();
  await crawls([own, { ...full, performers: [band] }]);
  await crawls([full], 1);
  await isOne(full.event_url as string, hall, 2, "the festival has the whole bill, the band's listing is gone: the same concert");

  await fresh("31: the band's listing says more while the festival's is gone");
  await crawls([own, full]);
  await crawls([more], 5);
  same((await concerts()).length, 1, 'one concert for a week');
  await crawls([more], 3);
  same((await concerts()).map((c) => [c.eventUrl, c.sources.length]), [[full.event_url, 1], [more.event_url, 1]], 'then two');

  await fresh('32: a repost goes to the concert with its headliner');
  const [atClub, atHall, atArena] = [listing('A', 'own', [band], club), full, listing('X', 'moved', festival, arena)];
  await crawls([atClub, atHall]);
  await crawls([atClub, atHall, atArena]);
  same((await concerts()).map((c) => [c.eventUrl, c.venue, c.sources.length]), [[atClub.event_url, club, 1], [atArena.event_url, arena, 2]],
    'the festival moves, the band keeps its show elsewhere');
  await cleanup();
  const without2: Rec = { ...full, performers: [fest, third] };
  const again = { ...full, event_url: url('again', 'C') };
  await crawls([own, without2]);
  await crawls([own, without2, again]);
  same((await concerts()).map((c) => [c.eventUrl, c.sources.length]), [[own.event_url, 1], [again.event_url, 2]],
    "the festival posted again with the band: the festival, not the band's own evening");
}

async function lineups() {
  await fresh('links follow the lineup (#57)');
  const [A, B, C, D] = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((n) => P + n);
  const rec = (performers: string[], eventUrl = link('lineup', 9_100_001)) => data(eventUrl, { performers });
  const links = async () => linksOf(await one());
  const all = (headliner: string, ...rest: string[]) => Object.fromEntries([headliner, ...rest].sort().map((n) => [n, n === headliner]));
  for (const [performers, want, what] of [
    [[A, B, C], all(A, B, C), 'A, B, C linked, A the headliner'],
    [[A, B], all(A, B), 'C left'],
    [[A, B, C], all(A, B, C), 'C comes back'],
    [[B, C], all(B, C), 'the headliner left: the next one is it'],
    [[C, B], all(C, B), 'the order changed: so does the headliner'],
    [[D, C, B], all(D, C, B), 'a new act on top'],
    [[D.toUpperCase(), C.replace('a', 'á'), B], all(D, C, B), 'another spelling is the same artist'],
  ] as const) {
    const done = await up(rec([...performers]));
    same(await links(), want, what);
    if (what === 'C left') same(done.said.filter((l) => l.includes('left the lineup')).map((l) => l.split(': ').pop()), [C], 'and it is said');
  }
  await cleanup();
  await up(rec([A, B, C]));
  const repost = rec([A, B, C], link('again', 9_100_099));
  await up(repost);
  await up({ ...repost, performers: [B] });
  same(await links(), all(A, B, C), 'a second listing with another lineup removes nothing');
  await up(rec([C]), nowSec() - 3600);
  same(await links(), all(A, B, C), 'nor does a replay of an older page');
}

async function missingValues() {
  await fresh('a record never replaces what is known with nothing (#68)');
  const users = await userRows();
  let n = 0;
  const complete: Rec = {
    event_name: P + 'Fest', date_start: '2027-05-20', date_end: '2027-05-22', venue: 'Old Hall', city: town, country: 'Germany', postal_code: '10115',
    performers: [P + 'A', P + 'B'], image_url: 'https://test.example/a.jpg', organizer: 'Promoter', organizer_url: 'https://test.example/promoter',
    ticket_links: ['https://test.example/tickets'],
  };
  /** A concert stored in full and then crawled as `changes` say. */
  async function after(changes: Rec, before: Rec = {}) {
    const base = { ...complete, ...before, event_url: link(`m${n}`, 9_700_000 + n), venue: `Old Hall ${n}` };
    n++;
    const get = () => prisma.concert.findFirstOrThrow({ where: { eventUrl: base.event_url } });
    await up(base);
    const { updatedAt: _a, ...old } = await get();
    const done = await write([{ ...base, ...changes }]);
    const { updatedAt: _b, ...now } = await get();
    return { old, now, done, changed: (Object.keys(old) as (keyof typeof old)[]).filter((f) => old[f] !== now[f]).sort() };
  }
  const optional = Object.keys(complete).filter((k) => !['performers', 'date_start', 'city', 'country'].includes(k));
  const blank = { venue: ' ', event_name: '', postal_code: '', image_url: '', organizer: ' ', organizer_url: '', date_end: '' };
  for (const [what, nothing] of [['null', Object.fromEntries(optional.map((k) => [k, null]))], ['blank', { ...Object.fromEntries(optional.map((k) => [k, null])), ...blank }]] as const) {
    const { changed, done } = await after(nothing);
    same([changed, done.rejected], [[], []], `${what}: all stored values stay`);
  }
  let r = await after({ ticket_links: [] });
  same([r.changed, r.now.ticketLinks], [['ticketLinks'], '[]'], 'no offers on the page: the old ones go');
  r = await after({ venue: 'New Hall', image_url: null });
  same([r.now.venue, r.now.imageUrl], ['New Hall', r.old.imageUrl], 'a new hall is stored, the poster stays');
  r = await after({ city: elsewhere, venue: null, postal_code: null });
  same([r.changed, r.now.venue, r.now.postalCode], [['cityMappingId', 'postalCode', 'venue'], '', null], 'another city: not the old hall or postal code');
  // Stored as one city, and still two towns (#346)
  const cities = (await prisma.cityNormalized.aggregate({ _max: { id: true } }))._max.id ?? 0;
  const spellings = (await prisma.cityMapping.aggregate({ _max: { id: true } }))._max.id ?? 0;
  r = await after({ city: 'Saint-Denis', venue: null, postal_code: null }, { city: 'Paris', country: 'France' });
  same([r.changed, r.now.venue, r.now.postalCode], [['cityMappingId', 'postalCode', 'venue'], '', null], 'from Paris to its suburb: not the old hall either');
  const own = readSaid((await prisma.concertSource.findFirstOrThrow({ where: { concertId: r.now.id } })).said)!;
  same([own.city, own.venue, own.postal_code], ['Saint-Denis', null, null], 'nor does the listing say so any more');
  await cleanup();
  await prisma.cityMapping.deleteMany({ where: { id: { gt: spellings } } });
  await prisma.cityNormalized.deleteMany({ where: { id: { gt: cities } } });
  r = await after({ venue: 'New Hall', postal_code: null });
  same([r.changed, r.now.postalCode], [['postalCode', 'venue'], null], 'another hall: not the old postal code');
  r = await after({ venue: `OLD HALL ${n}`, postal_code: null });
  same(r.changed, ['venue'], 'the same hall in other letters: the postal code stays');
  r = await after({ organizer: 'Somebody else', organizer_url: null });
  same([r.changed, r.now.organizerUrl], [['organizer', 'organizerUrl'], null], "another organizer: not the old one's link");
  r = await after({ date_start: '2027-06-01', date_end: null });
  same([r.now.dateStart, r.now.dateEnd], [day('2027-06-01'), day('2027-06-01')], 'another day: not the old last day');
  r = await after({ date_end: 'soon' });
  same([r.changed, r.done.rejected, r.done.lines.filter((l) => l.level === 'warn').length], [[], [], 1], 'a last day nobody can read: as if left out, with a warning');
  r = await after({ date_end: '2027-05-19' });
  same(r.now.dateEnd, day('2027-05-20'), 'an end before the start is the start day');
  for (const bad of [null, '2027-05-20T20:00:00+02:00', '1810771200']) {
    r = await after({ date_start: bad, venue: 'New Hall' });
    same([r.changed, r.done.rejected.map((x) => [x.kind, x.reason.split(':')[0]])], [[], [['invalid', 'date_start']]], `${bad}: no real date, the concert stays`);
  }
  const bare = { event_url: link('bare', 9_799_999), date_start: '2027-07-01', city: town, country: 'Germany', performers: [P + 'A'] };
  await up(bare);
  const c = await prisma.concert.findFirstOrThrow({ where: { eventUrl: bare.event_url } });
  same([c.eventName, c.venue, c.dateEnd, c.ticketLinks, c.imageUrl], ['', '', day('2027-07-01'), '[]', null], 'a new concert with only what it needs');
  same(await userRows(), users, 'no UserConcert or UserArtist row is written');
}

/** Too long for a TEXT column: a record that is all right and still can't be written. */
const crowd = Array.from({ length: 300 }, (_, i) => `${P}${i} ${'x'.repeat(230)}`);

async function longTexts() {
  await fresh('texts longer than their column (#274)');
  const columns: Record<keyof typeof MAX_CHARS, string> = {
    event_name: 'Concert.eventName', venue: 'Concert.venue', city: 'CityMapping.originalCity', postal_code: 'Concert.postalCode', performers: 'Artist.name',
    image_url: 'Concert.imageUrl', organizer: 'Concert.organizer', organizer_url: 'Concert.organizerUrl',
  };
  const rows = await prisma.$queryRaw<{ name: string; chars: bigint | null }[]>`
    SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) AS name, CHARACTER_MAXIMUM_LENGTH AS chars FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()`;
  const chars = new Map(rows.map((row) => [row.name, Number(row.chars)]));
  same(MAX_CHARS, Object.fromEntries(Object.entries(columns).map(([field, column]) => [field, chars.get(column)])), 'the limits are those of the columns');

  const long = data(link('long', 9_950_000), {
    event_name: P + '🤘'.repeat(500), venue: P + 'v'.repeat(500), postal_code: '1'.repeat(21), performers: [head, P + '🤘'.repeat(255)],
    image_url: 'i'.repeat(501), organizer: 'o'.repeat(256), organizer_url: 'https://test.example/promoter',
  });
  let done = await write([long]);
  const c = await one();
  same([done.rejected, Array.from(c.eventName).length, c.venue.length, c.postalCode, c.imageUrl, c.organizer, c.organizerUrl], [[], 500, 500, null, null, null, null],
    'stored: names are cut, what a concert can live without is left out');
  same([names(c).map((name) => Array.from(name).length), JSON.parse(c.performers).every((name: string) => name.isWellFormed())], [[head.length, 255], true], 'with both artists');
  same(done.lines.filter((l) => l.level === 'warn' && l.text.includes(long.event_url as string)).length, 6, 'the log names each field');
  done = await write([long]);
  same([done.concerts_created, done.concerts_updated, done.artists_created, done.artist_concert_links_created], [0, 0, 0, 0], 'the same page again changes nothing');
  await up({ ...long, organizer: 'Promoter', postal_code: '10115' });
  await up(long);
  const later = await one();
  same([later.organizer, later.organizerUrl, later.postalCode], ['Promoter', 'https://test.example/promoter', '10115'], 'what was known stays');
  done = await write([data(link('city', 9_950_010), { city: P + 'x'.repeat(255) })]);
  same(done.rejected.map((r) => [r.kind, r.reason]), [['invalid', 'city longer than 255 characters']], 'a city is not cut: refused at once, not tried again');
}

async function pages() {
  await fresh('a page: counts, shared artists, the same page twice');
  const users = await userRows();
  const two = [['a', 'BandA'], ['b', 'BandB']].map(([slug, name]) =>
    data(link(slug, 9_320_001 + slug.charCodeAt(0)), { performers: [P + name, P + 'Shared'], date_end: '2027-05-22', ticket_links: ['https://t.example/1'] }));
  const before = await prisma.concert.count();
  let done = await write(two);
  const { lines: _l, said: _s, ...result } = done;
  same(result, {
    received: 2, before, after: before + 2, new: 2, concerts_created: 2, concerts_updated: 0, artists_created: 3,
    artist_concert_links_created: 4, errors: 0, skipped: 0, rejected: [],
  }, 'the result of a new page');
  same((await concerts()).map(names), [[P + 'BandA', P + 'Shared'], [P + 'BandB', P + 'Shared']], 'every performer is linked, the shared one to both');
  done = await write(two);
  same([done.new, done.concerts_created, done.concerts_updated, done.artists_created, done.artist_concert_links_created, done.said], [0, 0, 0, 0, 0, []],
    'the same page again: nothing changes, nothing is said');
  same(await userRows(), users, 'no UserConcert or UserArtist row is written');
  const thrown = await writePage({}, { observedAt: nowSec(), tag: '[t]' }).then(() => 'none', (e: Error) => e.message);
  same(thrown, 'the page is no list of concerts', 'what is no list throws');

  await fresh('nothing is dropped silently (#60, #81)');
  const countryCount = await prisma.country.count();
  const rec = (i: number, over: Rec = {}) => data(link(`rej${i}`, 9_900_001 + i * 10), { event_name: P + i, performers: [`${P}Band ${i}`], ...over });
  done = await write([rec(0), 'not an object', rec(2, { performers: [] }), rec(3, { performers: 'Band' }), rec(4, { country: '' }),
    rec(5, { country: 'Narnia' }), rec(6, { event_url: null }), rec(7)]);
  same(done.rejected.map((r) => [r.index, r.kind]), [1, 3, 4, 5, 6].map((i) => [i, 'invalid']), 'rejected, all invalid');
  same(done.skipped, 1, 'a listing with no lineup yet is only counted');
  same([done.rejected[1].reason, done.rejected[2].reason], ['performers is not a list of strings', 'no country'], 'the reasons');
  check(/unknown country 'Narnia'/.test(done.rejected[3].reason), `an unknown country is named (${done.rejected[3].reason})`);
  same([done.rejected[0].event_url, done.rejected[3].event_url, done.rejected[3].event_name], [null, rec(5).event_url, P + 5], 'URL and name kept');
  same([done.errors, (await concerts()).map((c) => c.eventName).sort()], [1, [P + 0, P + 7]], 'the good records around them are written');
  same(await prisma.country.count(), countryCount, 'no country row for Narnia');
  check(done.said.some((l) => l.startsWith('Skipped record 2, no lineup yet')) && done.said.some((l) => l.startsWith('Rejected record 4: no country')), 'both are in the log');

  const lineless = (bare: number, full: number) => [...Array(bare).fill(rec(2, { performers: [] })), ...Array(full).fill(rec(0))];
  for (const [bare, full] of [[1, 0], [5, 5]]) {
    done = await write(lineless(bare, full));
    same([done.rejected, done.skipped], [[], bare], `${bare} of ${bare + full} without a lineup: skipped`);
  }
  done = await write(lineless(6, 4));
  same([done.rejected.map((r) => [r.index, r.reason, r.kind]), done.skipped], [[0, 1, 2, 3, 4, 5].map((i) => [i, 'no performers', 'invalid']), 0],
    'most of a page without: rejected, so the batch is PARTIAL');
  check(done.lines.some((l) => l.level === 'error' && l.text.includes('page parser broken')), 'and said');
  done = await write([rec(2, { performers: [], _lineups_missing: true })]);
  same(done.rejected.map((r) => r.reason), ['no performers'], 'such a record stays rejected on its own retry');
  done = await write([rec(8, { venue: null })]);
  same([done.rejected, (await prisma.concert.findFirst({ where: { eventUrl: rec(8).event_url as string } }))?.venue], [[], ''], 'a null venue is stored as empty');

  section('a replay keeps the newer data; a listing on the page counts as listed (#92)');
  const now = nowSec();
  const source = () => prisma.concertSource.findUniqueOrThrow({ where: { sourceId: 'cm:9900091' } });
  await up(rec(9, { venue: P + 'new venue' }), now);
  done = await up(rec(9, { venue: P + 'old venue' }), now - 3600);
  same((await prisma.concert.findFirst({ where: { eventUrl: rec(9).event_url as string } }))?.venue, P + 'new venue', 'the later scrape is kept');
  check(done.said.some((l) => l.includes('was seen after this record was scraped')), 'and the replay is said');
  const written = (await source()).lastSeenAt;
  for (const [i, [what, over]] of ([['no lineup any more', { performers: [] }], ['rejected', { country: null }], ['failed to write', { performers: crowd }]] as const).entries()) {
    done = await write([rec(9, over)], now + (i + 1) * 60);
    same((await source()).listedAt, now + (i + 1) * 60, `${what}: listed`);
  }
  same([done.errors, done.rejected.map((r) => r.kind)], [1, ['failed']], 'a write that fails may be tried again');
  await write([rec(9, { performers: [] })], now);
  same([(await source()).listedAt, (await source()).lastSeenAt], [now + 180, written], 'an older observation turns nothing back; lastSeenAt is of the data');
}

async function logs() {
  await fresh('what a crawl does can be read in the log (#93)');
  const bands = [0, 1, 2].map((n) => `${P}Band ${n}`);
  const rec = (n: number, number: number, over: Rec = {}) =>
    data(link(`log${n}`, number), { event_name: `${P}${n}`, venue: 'Old Hall', performers: [bands[0]], ...over });
  let done = await up(rec(0, 9_310_001));
  check(done.said.length === 1 && done.said[0].startsWith('New concert') && done.said[0].includes(`'${P}0': 2027-05-20, Old Hall, ${town}, Germany`), `a new concert (${done.said})`);
  same((await up(rec(0, 9_310_001))).said, [], 'an unchanged concert: nothing');
  const changed = { venue: 'New Hall', date_start: '2027-05-21', date_end: '2027-05-21', performers: [bands[0], bands[1]] };
  done = await up(rec(0, 9_310_001, changed));
  check(done.said.length === 1 && done.said[0].startsWith('Updated concert') && ["venue 'Old Hall' → 'New Hall'", 'dateStart 2027-05-20 → 2027-05-21', `performers +${bands[1]}`]
    .every((s) => done.said[0].includes(s)), `a changed concert, with what changed (${done.said})`);
  same(done.concerts_updated, 1, 'counted once');

  const second = rec(0, 9_310_002, changed);
  await up(second);
  same((await up(second)).said, [], 'a second listing that agrees: nothing');
  done = await up({ ...second, date_start: '2027-06-20', date_end: '2027-06-20' });
  check(done.lines.length === 1 && done.lines[0].level === 'log' && done.said[0].includes('Second listing cm:9310002')
    && done.said[0].includes('dateStart 2027-05-21 → 2027-06-20'), `one that disagrees (${done.said})`);
  same([(await one()).dateStart, JSON.parse((await one()).performers)], [day('2027-05-21'), bands.slice(0, 2)], 'and the concert is kept');
  same((await up({ ...second, venue: 'NEW HALL ', city: town.toUpperCase() })).said, [], 'another spelling of venue and city is no disagreement');

  const own = { ...changed, event_url: rec(0, 9_310_001).event_url as string };
  /** What an update of the concert says after "Updated concert …: ". */
  const says = async (over: Rec) => (await up(rec(0, 9_310_001, { ...own, ...over }))).said.filter((l) => l.startsWith('Updated')).map((l) => l.slice(l.indexOf("': ") + 3)).join(' | ');
  same(await says({ performers: [bands[1], bands[2]] }), `performers +${bands[2]}, -${bands[0]}`, 'who was added and removed');
  same(await says({ performers: [bands[2], bands[1]] }), 'performers reordered', 'only the order');
  same(await says({ performers: [bands[2], bands[1]], image_url: 'https://x/y.jpg', ticket_links: ['a'] }), 'imageUrl added; ticketLinks added', 'no long URLs');
  same(await says({ performers: [bands[2], bands[1]], ticket_links: [] }), 'ticketLinks removed', 'an empty list is none');
  await prisma.concert.update({ where: { id: (await one()).id }, data: { performers: 'broken' } });
  same(await says({ performers: [bands[2]] }), `performers +${bands[2]}`, 'a stored value that is not JSON names nobody');

  section('a write that fails late is not reported as done');
  const late = [rec(0, 9_310_001, { ...changed, performers: crowd }), rec(1, 9_310_005, { performers: [bands[0], P + 'Refused'] })];
  ({ done } = await meanwhile('artist.create', refused, () => write(late)));
  same([done.said.filter((l) => /^(Updated|New)/.test(l)), done.lines.map((l) => l.level)], [[], ['error', 'error']], 'only the two errors');
  same([done.concerts_created, done.concerts_updated, done.artists_created, done.errors], [0, 0, 0, 2], 'and not counted');
  done = await write([rec(1, 9_310_003, { performers: crowd })]);
  check(done.lines.length === 1 && done.lines[0].args.some((a) => a instanceof Error && !!a.stack), 'a failed write comes with its trace');
  done = await write([rec(2, 9_310_004, { country: 'Narnia' })]);
  check(done.lines.length === 1 && !done.lines[0].args.some((a) => a instanceof Error), 'none for a country nobody knows');
}

async function places() {
  await fresh('countries resolve from the bundled ISO data (#32)');
  let i = 0;
  const at = async (country: string) => {
    const eventUrl = link('country', 9_330_001 + i++);
    await up(data(eventUrl, { country, city: P + 'Somewhere' }));
    const { countryId } = await prisma.concert.findFirstOrThrow({ where: { sources: { some: { eventUrl } } } });
    return prisma.country.findUniqueOrThrow({ where: { id: countryId } });
  };
  for (const [name, code] of [['Kazakhstan', 'kz'], ['Armenia', 'am'], ['türkiye', 'tr'], ['TURKEY', 'tr'], ['KAZ', 'kz'], ['kz', 'kz'], ['Republic of Armenia', 'am']])
    same((await at(name)).code, code, `${name} → ${code}`);
  const czech = await at('Czech Republic');
  same((await at('Czechia')).id, czech.id, 'Czechia is the cz row');
  same((await prisma.country.findMany({ where: { code: { startsWith: 'cz' } } })).length, 1, 'no second code for it');
  const count = await prisma.country.count();
  const done = await write([data(link('atlantis', 9_330_100), { country: `${P}Atlantis` })]);
  same([done.rejected.map((r) => [r.reason, r.kind]), await prisma.country.count(), await prisma.country.count({ where: { code: 'xx' } })],
    [[[`unknown country '${P}Atlantis'`, 'invalid']], count, 0], 'an unknown name: no row, no xx');

  await fresh('cities: a mapping per spelling, one normalized city');
  const spellings = [P + 'Testmunde', P + 'Testmünde', P + 'Testmunde'];
  await write(spellings.map((city, n) => data(link('city', 9_330_200 + n), { city, date_start: `2027-05-2${n}`, date_end: `2027-05-2${n}` })));
  const maps = (await concerts()).map((c) => c.cityMapping);
  same([maps.map((m) => m.originalCity), maps[0].id !== maps[1].id, maps[0].id === maps[2].id], [spellings, true, true], 'as it is spelled, and reused');
  same([...new Set(maps.map((m) => m.cityNormalizedId))].length, 1, 'all on one CityNormalized');
  same(maps.map((m) => [m.latitude, m.longitude, m.coordsCheckedAt, m.source]), maps.map(() => [null, null, null, 'text_normalized']), 'coordinates come later');
}

/**
 * Another connection writes and commits right before the writer's `tx.<model>.<method>`, up to `times`.
 * Returns how often it did, and how many transactions the writer began.
 */
const second = new PrismaClient();
async function meanwhile<T>(at: string, hook: () => Promise<unknown>, work: () => Promise<T>, times = 1) {
  const real = prisma.$transaction;
  const seen = { met: 0, runs: 0 };
  const hooked = (tx: object) => new Proxy(tx, {
    get: (t, model) => {
      const delegate = Reflect.get(t, model);
      return new Proxy(delegate as object, {
        get: (d, method) => {
          const call = Reflect.get(d, method);
          if (`${String(model)}.${String(method)}` !== at) return call;
          return async (args: unknown) => {
            if (seen.met < times) {
              seen.met++;
              await hook();
            }
            return (call as (a: unknown) => unknown).call(d, args);
          };
        },
      });
    },
  });
  type Run = (fn: (tx: object) => unknown, options?: object) => Promise<unknown>;
  Object.assign(prisma, {
    $transaction: ((fn, options) => {
      seen.runs++;
      return (real as unknown as Run).call(prisma, (tx) => fn(hooked(tx)), options);
    }) satisfies Run,
  });
  try {
    return { done: await work(), ...seen };
  } finally {
    Object.assign(prisma, { $transaction: real });
  }
}

/** For meanwhile(): the database takes no such artist, and no other try helps. */
const refused = () => second.artist.create({ data: { name: 'x'.repeat(256), createdAt: 1, updatedAt: 1 } });

async function races() {
  await fresh('another writer commits in between (#68)');
  const users = await userRows();
  const stamp = { createdAt: 1_800_000_000, updatedAt: 1_800_000_000 };
  const germany = await prisma.country.findUniqueOrThrow({ where: { code: 'de' } });
  /** A venue of its own per record: else it would be a repost. */
  const rec = (n: number, performers: string[], over: Rec = {}) =>
    data(link(`race${n}`, 9_800_000 + n), { event_name: `${P}${n}`, venue: `Hall ${n}`, performers: performers.map((p) => P + p), ...over });
  const concert = async (n: number) => (await concerts()).find((c) => c.eventName === `${P}${n}`);

  let r = await meanwhile('artist.create', () => second.artist.create({ data: { name: P + 'Shared', ...stamp } }), () => write([rec(1, ['Opener', 'Shared'])]));
  same([r.met, r.runs, r.done.rejected, r.done.errors], [1, 2, [], 0], 'an artist added between look-up and insert: the record runs again');
  same([await prisma.artist.count({ where: { name: P + 'Shared' } }), (await concert(1))?.artists.length], [1, 2], 'one row of the artist, both linked');
  same([r.done.concerts_created, r.done.artists_created, r.done.artist_concert_links_created, r.done.said.filter((l) => l.startsWith('New concert')).length],
    [1, 1, 2, 1], 'only what was committed is counted and said');

  const normalized = normalizeCity(P + 'Newtown');
  r = await meanwhile('cityNormalized.create', () => second.cityNormalized.create({ data: { normalizedCity: normalized, countryId: germany.id, ...stamp } }),
    () => write([rec(2, ['A'], { city: P + 'Newtown' })]));
  same([r.met, r.done.rejected, !!(await concert(2)), await prisma.cityNormalized.count({ where: { normalizedCity: normalized } })], [1, [], true, 1], 'a normalized city: one row');
  const { id: cityNormalizedId } = await prisma.cityNormalized.findFirstOrThrow({ where: { normalizedCity: normalized } });
  r = await meanwhile('cityMapping.create',
    () => second.cityMapping.create({ data: { originalCity: P + 'NEWTOWN', countryId: germany.id, cityNormalizedId, source: 'text_normalized', ...stamp } }),
    () => write([rec(3, ['A'], { city: P + 'NEWTOWN' })]));
  same([r.met, r.done.rejected, !!(await concert(3)), await prisma.cityMapping.count({ where: { originalCity: P + 'NEWTOWN' } })], [1, [], true, 1], 'a mapping: one row');
  await prisma.country.deleteMany({ where: { code: 'is', id: { notIn: countries } } });
  r = await meanwhile('country.create', () => second.country.create({ data: { name: 'Iceland', code: 'is', ...stamp } }), () => write([rec(4, ['A'], { country: 'Iceland' })]));
  same([r.met, r.done.rejected, !!(await concert(4)), await prisma.country.count({ where: { code: 'is' } })], [1, [], true, 1], 'a country: one row');

  const touch = (data: Prisma.ConcertUpdateManyMutationInput) => () => second.concert.updateMany({ where: { eventName: P + 1 }, data });
  r = await meanwhile('concert.update', touch({ imageUrl: 'https://test.example/new.jpg' }), () => write([rec(1, ['Opener', 'Shared'], { venue: 'Another hall' })]));
  same([r.met, r.runs, r.done.rejected, (await concert(1))?.venue, (await concert(1))?.imageUrl],
    [1, 2, [], 'Another hall', 'https://test.example/new.jpg'], "a row changed after it was read (1020): written, the other's change stays");
  let tick = 1;
  r = await meanwhile('concert.update', () => touch({ updatedAt: tick++ })(), () => write([rec(1, ['Opener', 'Shared'], { venue: 'Third hall' }), rec(5, ['A'])]), 99);
  check(r.met > 1 && r.met < 10, `someone is faster every time: it gives up after a few attempts (${r.met})`);
  same([r.done.rejected.map((x) => x.kind), r.done.errors, r.done.concerts_updated, (await concert(1))?.venue, !!(await concert(5))],
    [['failed'], 1, 0, 'Another hall', true], 'handed back for a retry, nothing of it stored, the next record is');

  r = await meanwhile('artist.create', refused, () => write([rec(6, ['A', 'New'], { city: P + 'Halfway' })]));
  same([r.done.rejected.map((x) => x.kind), r.runs], [['failed'], 1], 'an artist the database refuses: no race, not tried again');
  same([await prisma.cityMapping.count({ where: { originalCity: P + 'Halfway' } }), !!(await concert(6)), await prisma.artist.count({ where: { name: P + 'A' } })],
    [0, false, 1], 'neither its city nor its concert stays, the artist from before does');

  section('two writers with the same page at the same time');
  const page = Array.from({ length: 12 }, (_, n) => rec(20 + n, [`Head ${n % 3}`, `Guest ${n}`, 'Everywhere'], { city: `${P}Place ${n % 4}` }));
  const { result: both } = await quietly(() => Promise.all([0, 1].map(() => writePage(page, { observedAt: nowSec(), tag: '[t]' }))));
  same(both.map((w) => w.rejected), [[], []], 'neither loses a record');
  same(both[0].concerts_created + both[1].concerts_created, 12, 'every concert is counted once');
  const stored = (await concerts()).filter((c) => Number(c.eventName.slice(P.length)) >= 20);
  same([stored.length, stored.every((c) => c.artists.length === 3)], [12, true], 'created once, with all its artists');
  same(await userRows(), users, 'no UserConcert or UserArtist row is written');
}

async function main() {
  await cleanupAll(); // of a run that was cut off
  countries = (await prisma.country.findMany({ select: { id: true } })).map((c) => c.id);
  try {
    for (const part of [identity, sources, venues, bills, lineups, missingValues, longTexts, pages, logs, places]) await part();
    section('what the writer has stored is what the listings say, put together by tell() (#345)');
    same([compared > 1000, unlike], [true, [['eventName', P + 'Event', P + 'Renamed']]], 'but for a gap: the listing that filled it says something else by now');
    await races(); // where others write, too
  } finally {
    await cleanupAll();
    await second.$disconnect();
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
