/**
 * Integration test for lib/dataSanity.ts (#30): what it calls wrong, what it lets pass,
 * and how it tells. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/data-sanity.test.ts
 */
import './require-test-db';
import { concertDayKey } from '@/lib/concertDates';
import { checkData, findProblems, ticketLinkProblem } from '@/lib/dataSanity';
import { prisma } from '@/lib/prisma';

const P = '__test_sanity_';
const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);
const TODAY = Math.floor(NOW / DAY) * DAY;
const SOON = TODAY + 30 * DAY;
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

const CHECKS = [
  'country codes that are not ISO 3166-1 alpha-2',
  'likely duplicates (same day, same city or venue, same headliner or one lineup inside the other)',
  'concerts whose pages disagree (another day, or more than 40 km apart)',
  'cities to regroup (/admin/ingest)',
  'cities without coordinates',
  'concerts without an artist',
  'concerts over before they were stored',
  'concerts more than two years ahead',
  'concerts with a broken ticket link',
];
const [CODES, DUPLICATES, DISAGREE, REGROUP, NO_COORDS, NO_ARTIST, OVER, FAR, LINKS] = CHECKS;

const stamp = { createdAt: NOW, updatedAt: NOW };
let countryId = 0;
type City = { id: number };
let known: City;
let other: City;
let band = 0;
let support = 0;
let guest = 0;
let made = 0;

/** What the console got while `run` ran. */
async function caught<T>(run: () => Promise<T>): Promise<{ result: T; warnings: string[]; log: string }> {
  const real = { log: console.log, warn: console.warn };
  const warnings: string[] = [];
  const lines: string[] = [];
  console.log = (...a: unknown[]) => void lines.push(a.join(' '));
  console.warn = (...a: unknown[]) => void warnings.push(a.join(' '));
  try {
    return { result: await run(), warnings, log: lines.join('\n') };
  } finally {
    Object.assign(console, real);
  }
}

interface Add {
  city?: City; artist?: number | null; start?: number; end?: number; created?: number;
  links?: string; venue?: string; lineup?: string[]; url?: string;
}
/** A stored concert; by default nothing about it is wrong, each at a venue of its own. */
async function add({ city = known, artist = band, start = SOON, end, created = NOW, links = '[]', venue, lineup = [], url }: Add = {}) {
  made++;
  return prisma.concert.create({
    data: {
      eventName: `${P}${made}`, eventUrl: url ?? `https://en.concerts-metal.com/concert_-_${P}${made}-${made}.html`,
      dateStart: start, dateEnd: end ?? start, venue: venue ?? `Venue ${made}`, cityMappingId: city.id, countryId,
      performers: JSON.stringify(lineup), ticketLinks: links, createdAt: created, updatedAt: created,
      ...(artist !== null && { artists: { create: { artistId: artist, isPrimary: true, ...stamp } } }),
    },
  });
}
type Concert = Awaited<ReturnType<typeof add>>;
const change = (c: Concert, data: Parameters<typeof prisma.concert.update>[0]['data']) =>
  prisma.concert.update({ where: { id: c.id }, data });
const remove = (...concerts: Concert[]) => prisma.concert.deleteMany({ where: { id: { in: concerts.map((c) => c.id) } } });

async function problems(): Promise<Record<string, string[]>> {
  const { result } = await caught(() => findProblems('[t]', NOW));
  if (Object.keys(result).join() !== CHECKS.join()) check(false, `every check reports: ${Object.keys(result)}`);
  return Object.fromEntries(Object.entries(result).filter(([, lines]) => lines.length > 0));
}
const nothing = async (msg: string) => {
  const found = await problems();
  check(Object.keys(found).length === 0, `${msg}${Object.keys(found).length ? `: ${JSON.stringify(found)}` : ''}`);
};
const lines = async (kind: string) => (await problems())[kind] ?? [];

/** The report lists exactly this concert under this check, and nothing under the others. */
async function finds(kind: string, c: Concert, msg: string) {
  const found = await problems();
  check(Object.keys(found).join() === kind && found[kind].length === 1 && found[kind][0].includes(`#${c.id} `),
    `${msg}: ${JSON.stringify(found)}`);
  await remove(c);
}

async function cleanup() {
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } }); // sources and links cascade
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
}

async function city(name: string) {
  const { id: cityNormalizedId } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId, ...stamp } });
  return prisma.cityMapping.create({
    // In the North Sea: nobody's suburb
    data: { originalCity: P + name, cityNormalizedId, countryId, latitude: 54.8, longitude: 6.5, source: 'manual', ...stamp },
  });
}

async function main() {
  ({ id: countryId } = await prisma.country.findFirstOrThrow({ where: { code: 'de' } }));
  known = await city('Known');
  other = await city('Other');
  [band, support, guest] = await Promise.all(['Band', 'Support', 'Guest'].map(async (n) => (await prisma.artist.create({ data: { name: P + n, ...stamp } })).id));

  console.log('— ordinary records —');
  await add({ links: JSON.stringify([{ vendor: 'Fnac', url: 'lkt_82107.html', price: '59.1 EUR' },
    'https://tickets.example/?a=1&b=2', 'https://tickets.example/?ids[]=1&to=[[x]]', 'https://tickets.example/my tickets']) });
  await add({ artist: support }); // the same day and city, another headliner
  await add({ start: SOON + DAY }); // the same band the next day
  await add({ start: TODAY, artist: support });
  await add({ start: TODAY - DAY, created: NOW, artist: support }); // last night's show, still listed by the source
  await add({ start: SOON - 5 * DAY, end: SOON - 3 * DAY }); // a festival
  await add({ start: TODAY - 40 * DAY, created: NOW - 8 * DAY }); // stored late, but over a week ago: reported long since
  const vanished = await add({ start: SOON + 2 * DAY });
  const over = await add({ start: TODAY - 40 * DAY, created: NOW - 60 * DAY });
  await prisma.concert.updateMany({ where: { id: { in: [vanished.id, over.id] } }, data: { delistedAt: NOW - 50 * DAY } });
  await nothing('nothing is wrong with them');
  const clean = await caught(() => checkData('[t]', undefined, NOW));
  check(clean.result.outcome === 'DONE' && clean.result.summary === 'nothing looks wrong' && !clean.result.error,
    `a good run (${JSON.stringify(clean.result)})`);
  check(clean.warnings.length === 0 && clean.log.includes('[t] Nothing looks wrong'), 'no warning');
  check(clean.log.includes('[t] Checking 9 concerts, 6 of them not over yet, 1 of those no longer listed by the source'),
    `counts what vanished: ${clean.log.split('\n')[0]}`);

  console.log('— each kind of bad record —');
  await finds(FAR, await add({ start: TODAY + 800 * DAY }), 'more than two years ahead');
  await finds(OVER, await add({ start: TODAY - 40 * DAY }), 'stored 40 days after it was over');
  await finds(NO_ARTIST, await add({ artist: null }), 'no linked artist');
  const broken = ['oops', '{"url": "x"}', '[{"vendor": "Fnac"}]', '[{"url": {"href": "x"}}]', '["[object Object]"]',
    '["javascript:void(0)"]', '["http://"]', '["https://"]', '["https:///tickets/1"]', '["https://nowhere"]',
    '["https://no where.example/x"]', '["see our site"]', '["http://[x"]'];
  for (const links of broken) await finds(LINKS, await add({ links, start: SOON + 5 * DAY }), `ticket links ${links}`);

  console.log('— how a broken link is quoted —');
  const page = 'https://en.concerts-metal.com/x-1.html';
  const quoted: [string, string | null][] = [
    ['[{"vendor": "Fnac", "p": [1, null, true], "c": "€"}]', 'no URL in {"vendor": "Fnac", "p": [1, null, true], "c": "\\u20ac"}'],
    ['["  "]', 'no URL in "  "'],
    ['["see\\nour\\u00a0site"]', "'see\\nour\\xa0site'"],
    ['["it\'s here"]', '"it\'s here"'],
    [`["no ${'a'.repeat(100)}"]`, `'no ${'a'.repeat(77)}'`],
    ['["//cdn.example.com/x", "lkt_1.html", " https://t.example "]', null],
    ['["//nohost/x"]', "'//nohost/x'"],
  ];
  for (const [links, want] of quoted) {
    const got = ticketLinkProblem(links, page);
    check(got === want, `${links.slice(0, 60)} → ${got}`);
  }

  console.log('— more concerts than are read at a time —');
  const evening = { start: SOON + 20 * DAY, venue: 'Hall' };
  const first = await add(evening);
  await prisma.concert.createMany({ data: Array.from({ length: 510 }, (_, i) => ({
    eventName: `${P}many`, eventUrl: `https://en.concerts-metal.com/concert_-_${P}many-${8000000 + i}.html`, dateStart: evening.start, dateEnd: evening.start,
    venue: `Room ${i}`, cityMappingId: known.id, countryId, performers: '[]', ticketLinks: '[]', ...stamp,
  })) });
  const last = await add({ ...evening, links: '["see our site"]' });
  const many = await problems();
  check(many[DUPLICATES]?.length === 1 && [first, last].every((c) => many[DUPLICATES][0].includes(`#${c.id} `)), 'the first and the last are one show');
  check(many[LINKS]?.length === 1 && many[LINKS][0].includes(`#${last.id} `), 'the last one has a broken link');
  await prisma.concert.deleteMany({ where: { eventName: `${P}many` } });
  await remove(first, last);

  console.log('— cities without coordinates —');
  const lost = await city('Lost');
  await prisma.cityMapping.update({ where: { id: lost.id }, data: { latitude: null, longitude: null, createdAt: NOW - 60 } });
  const there = await add({ city: lost, artist: support, start: SOON + 2 * DAY });
  await nothing('a city stored just now waits for the backfill');
  await prisma.cityMapping.update({ where: { id: lost.id }, data: { createdAt: NOW - 2 * DAY } });
  check((await lines(NO_COORDS)).join().includes('never looked up, 1 concert(s), e.g. #'), 'two days later it is a finding');
  await prisma.cityMapping.update({ where: { id: lost.id }, data: { coordsCheckedAt: NOW } });
  const unknown = await lines(NO_COORDS);
  check(unknown.length === 1 && unknown[0].includes('does not know it'), 'the geocoder does not know it');
  await change(there, { dateStart: TODAY - 3 * DAY, dateEnd: TODAY - 3 * DAY, createdAt: TODAY - 9 * DAY });
  await nothing('no finding once its concerts are over');

  console.log('— cities to regroup —');
  // As the old rule left it. The made-up name is the city's only: the list of places has to know the spelling
  const dortmund = await prisma.cityNormalized.create({ data: { normalizedCity: `${P}Dortmund`, countryId, geonameId: 2935517, ...stamp } });
  const bochum = await prisma.cityMapping.create({ data: { originalCity: 'Bochum', cityNormalizedId: dortmund.id, countryId, latitude: 51.48, longitude: 7.216, source: 'geocoded', ...stamp } });
  const grouped = await lines(REGROUP);
  check(grouped.length === 1 && grouped[0] === `Bochum (de) in ${P}Dortmund: should be Bochum`, `a neighbour that is stored as a suburb: ${JSON.stringify(grouped)}`);
  await prisma.cityMapping.delete({ where: { id: bochum.id } });

  console.log('— likely duplicates —');
  const day = SOON + 10 * DAY;
  const a = await add({ start: day, venue: 'TBD' });
  const b = await add({ start: day, venue: 'Studio 30' });
  const both = await problems();
  check(Object.keys(both).join() === DUPLICATES && both[DUPLICATES].length === 1
    && both[DUPLICATES][0].startsWith(`${P}Band: #${a.id} `) && both[DUPLICATES][0].includes(` | #${b.id} `),
    `same day, city and headliner, one without a venue, once: ${JSON.stringify(both)}`);
  await change(a, { venue: 'Hall' });
  await nothing('two known venues, posted together: an artist may play twice a day');
  await change(b, { eventUrl: `https://en.concerts-metal.com/concert_-_${P}later-${made + 5000}.html` });
  check((await lines(DUPLICATES)).length === 1, 'the second one posted weeks later: it moved');
  await change(a, { venue: 'TBD' });
  await change(b, { eventUrl: b.eventUrl, cityMapping: { connect: { id: other.id } } });
  await nothing('another city: two concerts');
  await change(a, { venue: 'STUDIO 30 ' });
  check((await lines(DUPLICATES)).length === 1, 'another city but the same venue: one show again');
  await prisma.concert.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { venue: 'tba' } });
  await nothing('an unknown venue is not a place two concerts share');
  await prisma.concert.updateMany({
    where: { id: { in: [a.id, b.id] } },
    data: { venue: 'Studio 30', dateStart: TODAY - 3 * DAY, dateEnd: TODAY - 3 * DAY, createdAt: TODAY - 9 * DAY },
  });
  await nothing('no finding once they are over');

  console.log('— what the source says of the listings —');
  const moved = await add({ start: day + DAY, venue: 'Hall' });
  const gone = await add({ start: day + DAY, venue: 'Club' });
  const listing = (c: Concert, listedAt: number) => prisma.concertSource.create({
    data: { sourceId: `cm:${/-(\d+)\.html/.exec(c.eventUrl)![1]}`, concertId: c.id, eventUrl: c.eventUrl, lastSeenAt: NOW, listedAt },
  });
  await listing(moved, NOW - 5 * DAY);
  await listing(gone, NOW);
  await nothing('the earlier listing was not on a page, but no crawl has looked for it');
  await prisma.ingestBatch.createMany({
    data: [3, 2, 1].map((n) => ({ batchId: `${P}${n}-de-p1`, status: 'DONE', payload: '', listings: 3, createdAt: NOW - n * DAY })),
  });
  check((await lines(DUPLICATES)).length === 1, 'three have: it is gone, the show moved');
  await prisma.ingestBatch.deleteMany({ where: { batchId: { startsWith: P } } });
  await remove(moved, gone);
  // From another site, so the script that merges leaves it: a person has to look
  const elsewhere = await add({ start: day, venue: 'TBD', url: `https://other.example/${P}` });
  const numbered = await add({ start: day, venue: 'Hall' });
  const pair = await lines(DUPLICATES);
  check(pair.length === 1 && pair[0].includes(`#${elsewhere.id} `) && pair[0].includes(`#${numbered.id} `), 'one of them from another site');
  await remove(elsewhere, numbered);

  console.log('— likely duplicates under different headliners (#135) —');
  const fest = SOON + 20 * DAY;
  const own = await add({ start: fest, venue: 'Hall', artist: support, lineup: ['Support'] });
  const bill = await add({ start: fest, venue: 'Hall', lineup: ['Band', 'Other', 'Support'] });
  await add({ start: fest, venue: 'Hall', artist: guest, lineup: ['Guest', 'Other'] });
  let found = await lines(DUPLICATES);
  check(found.length === 1 && found[0].includes(`#${own.id} `) && found[0].includes(`#${bill.id} `) && found[0].split(' | ').length === 2,
    `a band at its festival, once; not another evening with one of its bands: ${found}`);
  const third = await add({ start: fest, venue: 'TBD', artist: support, lineup: ['Support'] });
  found = await lines(DUPLICATES);
  check(found.length === 1 && found[0].split(' | ').length === 3, `three listings of one show are one finding: ${found}`);
  await remove(third);
  await change(own, { cityMapping: { connect: { id: other.id } } });
  check((await lines(DUPLICATES)).length === 1, 'the same venue in a city spelled in another way');
  await change(own, { cityMapping: { connect: { id: known.id } }, dateEnd: fest + DAY });
  await nothing('other days: no finding, as for the script that merges');
  await change(own, { dateEnd: fest, venue: 'Club' });
  await nothing('the band at another venue, posted together: it may play twice');
  await prisma.concert.updateMany({
    where: { id: { in: [own.id, bill.id] } }, data: { dateStart: TODAY - 3 * DAY, dateEnd: TODAY - 3 * DAY, createdAt: TODAY - 9 * DAY },
  });

  console.log('— what a search has found (#345) —');
  const tour = SOON + 40 * DAY;
  const far = await city('Far');
  await prisma.cityMapping.update({ where: { id: far.id }, data: { latitude: 52.4 } }); // 270 km south
  const says = (c: Concert, over: object = {}) => JSON.stringify({
    event_name: null, date_start: concertDayKey(c.dateStart), date_end: null, venue: null, city: `${P}Known`, country: 'Germany', postal_code: null,
    performers: [], image_url: null, organizer: null, organizer_url: null, ticket_links: null, ...over,
  });
  const source = (sourceId: string, c: Concert, over: object = {}) => prisma.concertSource.create({
    data: { sourceId, concertId: c.id, eventUrl: c.eventUrl, lastSeenAt: NOW, said: says(c, over) },
  });
  const address = `https://band.example/${P}tour`;
  const searched = await add({ start: tour, venue: 'TBD', url: address });
  const row = await source(`web:${band}:${concertDayKey(tour)}`, searched);
  await nothing('a concert that only a search knows');
  const crawled = await add({ start: tour, venue: 'Hall', city: far, artist: support, lineup: ['Support', 'Band'] });
  await prisma.artistConcert.create({ data: { artistId: band, concertId: crawled.id, isPrimary: false, ...stamp } });
  await source('cm:7000001', crawled);
  found = await lines(DUPLICATES);
  check(found.length === 1 && [searched, crawled].every((c) => found[0].includes(`#${c.id} `)), `beside one with the band on its bill, in another city: ${found}`);
  const second = await source(`web:${band}:${concertDayKey(tour)}:2`, crawled, { city: `${P}Far` });
  await nothing('the search has found both: two shows');
  await prisma.concertSource.delete({ where: { sourceId: second.sourceId } });
  await prisma.concertSource.update({ where: { sourceId: row.sourceId }, data: { goneAt: NOW } });
  await nothing('its page no longer has it');
  await prisma.concertSource.update({ where: { sourceId: row.sourceId }, data: { goneAt: null } });
  await change(crawled, { dateStart: tour + DAY, dateEnd: tour + DAY });
  await nothing('the next day');
  await remove(crawled);

  await source('cm:7000002', searched);
  const change2 = (over: object) => prisma.concertSource.update({ where: { sourceId: row.sourceId }, data: { said: says(searched, over) } });
  await nothing('page and listing agree');
  await change2({ date_start: concertDayKey(tour + DAY) });
  found = await lines(DISAGREE);
  check(found.length === 1 && found[0].startsWith(`${P}Band on ${concertDayKey(tour + DAY)} in ${P}Known (${address}): #${searched.id} `), `the page names another day: ${found}`);
  await change(searched, { dateEnd: tour + 2 * DAY });
  await nothing('one of its days');
  await change(searched, { dateEnd: tour });
  await change2({ city: `${P}Far` });
  check((await lines(DISAGREE)).length === 1, 'a city far away');
  await change2({ city: `${P}Other` });
  await nothing('one nearby');
  await remove(searched);

  console.log('— country codes —');
  for (const code of ['xx', 'cz_1', 'IS', 'uk']) { // Iceland is "is"
    const { id } = await prisma.country.create({ data: { name: `${P}land`, code, ...stamp } });
    found = await lines(CODES);
    check(found.length === 1 && found[0] === `${P}land: "${code}"`, `"${code}" is not a code: ${found}`);
    await prisma.country.delete({ where: { id } });
  }

  console.log('— the run —');
  const bad: Concert[] = [];
  for (let i = 0; i < 3; i++) bad.push(await add({ start: TODAY + (800 + i) * DAY }));
  await add({ artist: null, start: SOON + 3 * DAY });
  const run = await caught(() => checkData('[t]', undefined, NOW, 2));
  check(run.result.outcome === 'DONE' && run.result.summary === '1 concerts without an artist, 3 concerts more than two years ahead'
    && !run.result.error, `what it found (${JSON.stringify(run.result)})`);
  const w = run.warnings;
  check(w.length === 6 && w[0] === `[t] 1 ${NO_ARTIST}` && w[2] === `[t] 3 ${FAR}` && w[3].startsWith('[t]   #')
    && w[3].includes(bad[0].eventUrl) && w[5] === '[t]   ... and 1 more',
    `a warning for each check, one per example, one for the rest: ${JSON.stringify(w)}`);
  const summary = (await caught(() => checkData('[t]', undefined, NOW))).result.summary;
  check(!!summary && !summary.includes('('), 'no brackets in the summary');

  const stopped = new AbortController();
  stopped.abort(new Error('enough'));
  const threw = (p: Promise<unknown>) => p.then(() => '', (e: Error) => e.message);
  check(await threw(checkData('[t]', stopped.signal, NOW)) === 'enough', 'stops when told to');
  await prisma.$executeRawUnsafe('RENAME TABLE `Country` TO `Country_away`');
  const unreadable = await threw(caught(() => checkData('[t]', undefined, NOW)))
    .finally(() => prisma.$executeRawUnsafe('RENAME TABLE `Country_away` TO `Country`'));
  check(unreadable.includes('Country'), 'a database it cannot read: the run fails');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
