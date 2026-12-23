/**
 * Do both writers store the same (#71)? The same pages in the same order go through the Python one into
 * one database and through lib/ingest/ into another, and what they stored, reported and logged is compared.
 * Goes away together with the Python writer. By hand, on two test databases with the same content:
 *   COMPARE_DATABASE_URL=<Python's> DATABASE_URL=<the other> npx tsx tests/compare-writers.ts pages.ndjson
 *   … npx tsx tests/compare-writers.ts made-up 1 20       # seeds: a source that changes from crawl to crawl
 *
 * Recorded pages (INGEST_KEEP_PAYLOAD_DAYS), one line each, with `mariadb -N -r`:
 *   SELECT CONCAT('{"observedAt":', createdAt, ',"records":', payload, '}') FROM IngestBatch
 *   WHERE status = 'DONE' AND payload <> '' ORDER BY createdAt, id
 */
import './require-test-db';
import { spawn } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createInterface } from 'readline';
import { PrismaClient } from '@prisma/client';
import { writePage } from '@/lib/ingest/page';
import { prisma } from '@/lib/prisma';

const theirs = process.env.COMPARE_DATABASE_URL ?? '';
if (!/_test$/.test(new URL(theirs).pathname) || theirs === process.env.DATABASE_URL) throw new Error('COMPARE_DATABASE_URL: another database, whose name ends in _test');
const pythons = new PrismaClient({ datasourceUrl: theirs });

interface Page { observedAt: number; records: unknown[] }

const PYTHON = `
import json, logging, sys
sys.path.insert(0, sys.argv[1])
from database.writer import ConcertDatabaseWriter
lines = []
class Keep(logging.Handler):
    def emit(self, record): lines.append(record.getMessage())
logging.getLogger().addHandler(Keep()); logging.getLogger().setLevel(logging.INFO)
for page in sys.stdin:
    page = json.loads(page)
    with ConcertDatabaseWriter(user_id=None) as writer:
        writer.observed_at = page['observedAt']
        writer.write_concerts(page['records'])
        print(json.dumps({'stats': writer.stats, 'rejected': writer.rejected, 'log': lines}), flush=True)
    lines.clear()
`;

/** Error texts are each language's own, and so are the lines about a record that wasn't stored. */
const OWN_WORDS = /^(Error writing|Not stored|Rejected record|New country|Skipped record|Most of these|Created|Ignored the last day)/;
const lineOf = (text: string) => text.replace(/\b(concert|Concert) \d+/g, '$1 #').replaceAll("'None'", 'null').replace(/([:;]) city '(.*?)' →/, '$1 city $2 →').replace(/(Id) '?\d+'? → '?\d+'?/g, '$1 changed');

async function* inPython(pages: Page[]) {
  const child = spawn(process.env.PYTHON_BIN ?? 'python3', ['-c', PYTHON, join(__dirname, '../scripts')], { env: { ...process.env, DATABASE_URL: theirs }, stdio: ['pipe', 'pipe', 'inherit'] });
  child.stdin.end(pages.map((p) => `${JSON.stringify(p)}\n`).join(''));
  for await (const line of createInterface({ input: child.stdout })) if (line.startsWith('{"stats"')) yield JSON.parse(line);
}

async function inTypeScript(page: Page) {
  const log: string[] = [];
  const { log: info, warn, error } = console;
  console.log = console.warn = console.error = (line: string) => void log.push(line.replace(/^# /, ''));
  try {
    return { result: await writePage(page.records, { observedAt: page.observedAt, tag: '#' }), log };
  } finally {
    Object.assign(console, { log: info, warn, error });
  }
}

const compared = (rejected: { index: number; kind: string }[], log: string[], ...counts: number[]) => ({
  counts, rejected: rejected.map((r) => `${r.index} ${r.kind}`), log: log.filter((l) => !OWN_WORDS.test(l)).map(lineOf),
});

/** Everything the writers may touch, without IDs and the times of the run. */
async function stored(db: PrismaClient): Promise<Record<string, string[]>> {
  const concerts = await db.concert.findMany({
    include: { cityMapping: { include: { cityNormalized: true } }, countryObj: true, artists: { include: { artist: true } }, sources: true, aliases: true },
  });
  const tables = {
    concerts: concerts.map(({ id: _, createdAt: _c, updatedAt: _u, cityMappingId: _m, countryId: _n, cityMapping: city, countryObj: country, artists, sources, aliases, ...fields }) => ({
      ...fields, city: [city.originalCity, city.cityNormalized.normalizedCity], country: country.code,
      artists: artists.map((l) => l.artist.name + (l.isPrimary ? '*' : '')).sort(),
      sources: sources.map((s) => [s.sourceId, s.eventUrl, s.lastSeenAt, s.listedAt].join(' ')).sort(),
      aliases: aliases.map((a) => a.oldId).sort(),
    })),
    artists: (await db.artist.findMany()).map((a) => [a.name, a.mbid]),
    cities: (await db.cityMapping.findMany({ include: { cityNormalized: true, countryObj: true } })).map((m) => [m.originalCity, m.countryObj.code, m.cityNormalized.normalizedCity, m.source, m.latitude]),
    normalized: (await db.cityNormalized.findMany({ include: { country: true } })).map((c) => [c.normalizedCity, c.country.code]),
    countries: (await db.country.findMany()).map((c) => [c.name, c.code]),
    users: [await db.userConcert.count(), await db.userArtist.count()],
  };
  return Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => JSON.stringify(row)).sort()]));
}

/** → how many differences there are; the first few are shown. */
async function compare(what: string, pages: Page[]): Promise<number> {
  let [differ, records, i] = [0, 0, 0];
  const total: Record<string, number> = {};
  const show = (title: string, a: unknown, b: unknown) => {
    if (++differ <= 5) console.log(`${what}, ${title}\n  python ${JSON.stringify(a)}\n  ts     ${JSON.stringify(b)}`);
  };
  for await (const { stats, rejected, log } of inPython(pages)) {
    const page = pages[i++];
    const { result: r, log: ourLog } = await inTypeScript(page);
    const a = compared(rejected, log, stats.concerts_created, stats.concerts_updated, stats.artists_created, stats.artist_concert_links_created, stats.errors, stats.skipped_no_lineup);
    const b = compared(r.rejected, ourLog, r.concerts_created, r.concerts_updated, r.artists_created, r.artist_concert_links_created, r.errors, r.skipped);
    if (`${a.counts}` !== `${b.counts}`) show(`page ${i}: counts`, a.counts, b.counts);
    for (const key of ['rejected', 'log'] as const) {
      const line = Array.from({ length: Math.max(a[key].length, b[key].length) }).findIndex((_, n) => a[key][n] !== b[key][n]);
      if (line >= 0) show(`page ${i}: ${key}`, a[key][line], b[key][line]);
    }
    records += page.records.length;
    for (const [name, n] of Object.entries({ created: r.concerts_created, updated: r.concerts_updated, rejected: r.rejected.length, skipped: r.skipped })) total[name] = (total[name] ?? 0) + n;
    for (const line of ourLog) for (const word of ['posted again', 'disagrees', 'waiting for', 'looking it up again', 'newer data', 'left the lineup', 'eventUrl →', 'not moving']) if (line.includes(word)) total[word] = (total[word] ?? 0) + 1;
  }
  if (i !== pages.length) show('Python stopped early', i, pages.length);
  const [a, b] = await Promise.all([stored(pythons), stored(prisma)]);
  for (const table of Object.keys(a)) {
    const [inA, inB] = [new Set(a[table]), new Set(b[table])];
    const [onlyA, onlyB] = [a[table].filter((row) => !inB.has(row)), b[table].filter((row) => !inA.has(row))];
    if (onlyA.length + onlyB.length > 0 || a[table].length !== b[table].length) show(`${table}: ${onlyA.length} and ${onlyB.length} rows only here`, onlyA.slice(0, 2), onlyB.slice(0, 2));
  }
  console.log(`${what}: ${pages.length} pages, ${records} records, ${b.concerts.length} concerts in the end, ${differ} differences. ${JSON.stringify(total)}`);
  return differ;
}

/** Crawls of a made-up source, whose listings are renamed, moved, posted again, split and forgotten in between. */
function madeUp(seed: number): Page[] {
  let x = seed * 7919;
  const rnd = () => { x = (x + 0x6d2b79f5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const int = (n: number) => Math.floor(rnd() * n);
  const pick = <T,>(from: readonly T[]): T => from[int(from.length)];
  const maybe = (p: number) => rnd() < p;
  const DAY = 86400;
  const NOW = Math.floor(Date.now() / 1000);
  const iso = (d: number) => new Date((Math.floor(NOW / DAY) + d) * DAY * 1000).toISOString().slice(0, 10);

  const BANDS = ['Ärzte', 'Blind Guardian', 'Çelik', 'Die Straße', 'Eluveitie', 'Fear & "Loathing"', 'Gojira', 'Møl', 'Кино', 'Ye 🤘'];
  const VENUES = ['Hall', 'Hall', 'HALL', 'Club', 'Café', 'Cafe', 'TBD', 'T.B.C.', 'Venue TBA', '', null, undefined];
  const PLACES: [string, string][] = [['Köln', 'Germany'], ['Koln', 'Germany'], ['KÖLN', 'DE'], ['Köln', 'germany'], ['St. Pölten', 'Austria'], ['Saint Polten', 'AT'], ['Lyon (Décines-Charpieu)', 'France'], ['Lyon', 'France']];
  const text = (some: string) => pick([some, some, some, '', '  ', null, undefined]);
  const spelled = (name: string) => (maybe(0.08) ? pick([name.toUpperCase(), ` ${name}`, name.toLowerCase()]) : name);
  const bill = () => [...BANDS].sort(() => rnd() - 0.5).slice(0, 1 + int(5));

  type Listing = { number: number; slug: string; record: Record<string, unknown> };
  const days = Array.from({ length: 8 }, (_, i) => ({ day: i * 9, place: pick(PLACES), bill: bill(), base: 200_000 * (seed + 1) + i * 20_000 }));
  const used = new Set<number>();
  const post = (d = pick(days)): Listing => {
    let number: number;
    do number = d.base + pick([0, 0, 3000, 5000]) + int(15); while (used.has(number));
    used.add(number);
    const players = maybe(0.6) ? d.bill : maybe(0.5) ? d.bill.slice(int(d.bill.length)) : maybe(0.5) ? [...d.bill].reverse() : bill();
    const place = maybe(0.85) ? PLACES.filter(([, c]) => c[0].toLowerCase() === d.place[1][0].toLowerCase())[0] ?? d.place : pick(PLACES);
    return {
      number, slug: `x${int(5)}`, record: {
        event_name: text(`Show ${number}`), date_start: iso(d.day), date_end: pick([iso(d.day), iso(d.day), null, undefined, iso(d.day + 1), iso(d.day - 3), 'soon']), venue: pick(VENUES),
        city: place[0], country: place[1], postal_code: text(`${10000 + int(5)}`), performers: players.map(spelled), image_url: text(`https://i.example/${int(4)}.jpg`),
        organizer: text(`Org ${int(3)}`), organizer_url: text(`https://o.example/${int(3)}`),
        ticket_links: pick<unknown>([[], null, undefined, [{ vendor: 'Fnac', url: `t${int(3)}`, price: '38.9 €' }]]),
      },
    };
  };
  const site = Array.from({ length: 30 }, () => post());
  const change = (l: Listing) => {
    const other = post(days.find((d) => iso(d.day) === l.record.date_start) ?? pick(days));
    const field = pick(['slug', 'venue', 'venue', 'performers', 'performers', 'performers', 'date', 'place', 'rest', 'gone', 'back']);
    if (field === 'slug') l.slug = other.slug;
    else if (field === 'date') Object.assign(l.record, { date_start: other.record.date_start, date_end: maybe(0.3) ? iso(pick(days).day) : other.record.date_end });
    else if (field === 'place') Object.assign(l.record, { city: other.record.city, country: other.record.country });
    else if (field === 'rest') for (const key of ['event_name', 'postal_code', 'image_url', 'organizer', 'organizer_url', 'ticket_links']) l.record[key] = other.record[key];
    else if (field === 'gone') site.splice(site.indexOf(l), 1);
    else if (field === 'back') site.push(other);
    else l.record[field] = other.record[field];
  };
  const broken = (r: Record<string, unknown>) => ({ ...r, ...pick<object>([
    { performers: [] }, { performers: null }, { performers: [], _lineups_missing: true }, { performers: 'x' }, { performers: [''] }, { performers: ['A', 1] }, { date_start: '2027-02-30' }, { date_start: '' }, { date_start: '1950-01-01' }, { date_start: '2100-01-01' },
    { city: ' ' }, { city: undefined }, { country: 'Narnia' }, { country: null }, { event_url: '' }, { event_url: null }, { event_url: `https://en.concerts-metal.com/${'x'.repeat(500)}` }, { venue: 7 }, { ticket_links: {} },
    { venue: 'v'.repeat(300) }, { performers: ['Gojira', 'GOJIRA', 'Gojira'] }, { event_url: `https://other.example/${int(4)}` }, { event_url: `https://en.concerts-metal.com/x${int(4)}.html` },
  ]) });

  const pages: Page[] = [];
  let at = NOW - 200 * DAY;
  for (let crawl = 0; crawl < 25; crawl++) {
    at += pick([600, 3 * 3600, 12 * 3600, 12 * 3600, DAY, DAY, 3 * DAY, 9 * DAY]);
    for (let n = int(8); n--; ) if (site.length > 0) change(pick(site));
    const seen = [...site].sort(() => rnd() - 0.5).filter(() => maybe(0.9));
    for (let from = 0; from < seen.length; from += 12) {
      const records = seen.slice(from, from + 12).map((l) => {
        const record = { event_url: `https://${pick(['en', 'de', 'www'])}.concerts-metal.com/concert_-_${l.slug}-${l.number}.html`, ...l.record };
        return maybe(0.05) ? broken(record) : record;
      });
      // A batch that is tried again brings what the source said before
      pages.push({ observedAt: at + from * 5, records });
      if (maybe(0.08) && pages.length > 3) pages.push(pages[pages.length - 2 - int(3)]);
      if (maybe(0.02)) pages.push({ observedAt: at + from * 5 + 1, records: records.map((r) => ({ ...r, performers: [] })) });
    }
  }
  return JSON.parse(JSON.stringify(pages));
}

async function main() {
  const [what, from, to] = process.argv.slice(2);
  let differ = 0;
  if (what === 'made-up') {
    for (let seed = Number(from); seed <= Number(to ?? from); seed++) differ += await compare(`seed ${seed}`, madeUp(seed));
  } else {
    differ = await compare(what, readFileSync(what, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)));
  }
  await Promise.all([prisma.$disconnect(), pythons.$disconnect()]);
  process.exit(differ ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
