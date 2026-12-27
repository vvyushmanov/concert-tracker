/**
 * Data sanity report: concert records that look wrong (#30). Reads only, server only.
 *
 * It looks for:
 *   - countries whose code isn't ISO 3166-1 alpha-2;
 *   - likely duplicates: same day, same city or same venue, and the same headliner or
 *     one lineup inside the other. Two known venues in one city count only as a move
 *     (lib/sameShow.ts): an artist may play twice a day. lib/duplicates.ts has merged
 *     those in one city before. Of a concert that only a search knows (#345) the day, the
 *     country and one artist are enough: only a person can tell what the rules couldn't;
 *   - concerts whose pages disagree: one names another day, or a city far from where the concert is shown;
 *   - spellings of a city that are in the wrong one, or should be in another's (lib/regroup.ts): an admin regroups them;
 *   - concerts the map can't show: their city has no coordinates;
 *   - concerts without any linked artist;
 *   - dates over before the concert was stored, or more than two years ahead;
 *   - ticket links that aren't web addresses.
 *
 * Concerts that are over are left out: nobody sees them any more and nobody would
 * fix them. Only "over before it was stored" looks at them, and only at those stored
 * in the last week, so a finding goes away by itself. A listing without a
 * lineup is never stored (#81), so it isn't a finding either. Nor is a concert that
 * vanished from the source: the app marks it (#92), and the first line counts them.
 */
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { resolveCountry } from '@/lib/countryNames';
import { crawlsByCountry } from '@/lib/delisted';
import { distanceKm } from '@/lib/distance';
import { storedShow } from '@/lib/duplicates';
import { artistOf, FOUND, foundBy } from '@/lib/ingest/evenings';
import { readSaid } from '@/lib/ingest/said';
import { jobTag, redact } from '@/lib/jobLog';
import { runTask, type RunResult } from '@/lib/jobRuns';
import { prisma } from '@/lib/prisma';
import { planRegroup, storedCities } from '@/lib/regroup';
import { NEARBY_KM } from '@/lib/sameEvening';
import { fold, LISTING, noVenue, partOf, samePlace, type Show } from '@/lib/sameShow';
import { hostOf, urlParts } from '@/lib/urlParts';

const FAR_AHEAD = 2 * 365 * DAY;
const NEWLY_STORED = 7 * DAY;
/**
 * A city the coordinate backfill hasn't looked up yet isn't a finding for this
 * long: that job runs after the crawl too, and waits out a failing geocoder.
 */
const BACKFILL_GRACE = DAY;
/** It takes a second. */
const DEADLINE_S = 5 * 60;

/** So many records at a time: all of them at once, with everything in them, were 100 MB in memory (#269). */
const PART = 500;

/** `read` for these concerts, a part at a time. */
async function inParts<T>(concerts: { id: number }[], signal: AbortSignal | undefined, read: (ids: number[]) => Promise<T[]>): Promise<T[]> {
  const all: T[] = [];
  for (let i = 0; i < concerts.length; i += PART) {
    signal?.throwIfAborted();
    for (const one of await read(concerts.slice(i, i + PART).map((c) => c.id))) all.push(one);
  }
  return all;
}

/** Every concert a check can have something to say about, with its city. What only one check needs, it reads itself. */
async function loadConcerts(now: number) {
  const concerts = await prisma.concert.findMany({
    where: { OR: [{ dateEnd: { gt: now - DAY } }, { createdAt: { gt: now - NEWLY_STORED } }] },
    orderBy: [{ dateStart: 'asc' }, { id: 'asc' }],
    select: {
      id: true, eventName: true, eventUrl: true, dateStart: true, dateEnd: true, venue: true,
      createdAt: true, delistedAt: true, countryId: true, cityMappingId: true,
    },
  });
  // After the concerts: then none of them has a city that is missing here
  const cities = new Map((await prisma.cityMapping.findMany({
    select: { id: true, originalCity: true, cityNormalizedId: true, latitude: true, longitude: true, coordsCheckedAt: true, createdAt: true },
  })).map((m) => [m.id, m]));
  return concerts.map((c) => ({ ...c, city: cities.get(c.cityMappingId)! }));
}

type Stored = Awaited<ReturnType<typeof loadConcerts>>[number];

/** Who plays at these concerts, and what they say about their show. */
async function loadShows(concerts: Stored[], now: number, signal?: AbortSignal) {
  const crawls = await crawlsByCountry(now);
  const shows = await inParts(concerts, signal, async (ids) => (await prisma.concert.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, eventUrl: true, dateStart: true, dateEnd: true, venue: true, performers: true,
      countryObj: { select: { code: true } },
      cityMapping: { select: { cityNormalizedId: true } },
      artists: { where: { isPrimary: true }, select: { artist: { select: { id: true, name: true } } } },
      sources: { select: { sourceId: true, listedAt: true } },
    },
  })).map((c) => ({
    id: c.id,
    headliner: c.artists.at(-1)?.artist, // a concert is here once, even with two headliners
    show: storedShow(c, crawls),
  })));
  return new Map(shows.map((s) => [s.id, s]));
}

/** What the pages of concerts say that have more than one source, one of them a search: those that name another day or place than is shown. */
async function disagreeing(concerts: Stored[], now: number, signal?: AbortSignal): Promise<string[]> {
  const byId = new Map(concerts.map((c) => [c.id, c]));
  const rows = await prisma.concertSource.findMany({
    where: { sourceId: { startsWith: FOUND }, goneAt: null, concert: { dateEnd: { gt: now - DAY } } },
    orderBy: { sourceId: 'asc' }, select: { sourceId: true, concertId: true, eventUrl: true, said: true },
  });
  const lines: string[] = [];
  for (const row of rows) {
    signal?.throwIfAborted();
    const c = byId.get(row.concertId);
    const found = c && await foundBy(prisma, row);
    if (!found) continue;
    const { latitude: lat, longitude: lon } = c.city;
    const far = lat !== null && lon !== null && found.at !== null && c.city.cityNormalizedId !== found.cityId && distanceKm(found.at, { lat, lon }) > NEARBY_KM;
    if (far || found.start > c.dateEnd || found.end < c.dateStart) {
      lines.push(`${found.artist} on ${concertDayKey(found.start)} in ${readSaid(row.said)!.city} (${row.eventUrl}): ${describe(c)}`);
    }
  }
  return lines;
}

/** Concerts that only a search knows, each with those of one of its artists in the same country on the same days. Not when the search has found both. */
async function besideFound(concerts: Stored[]): Promise<[Stored, Stored][]> {
  const byId = new Map(concerts.map((c) => [c.id, c]));
  const live = { goneAt: null };
  const found = await prisma.concert.findMany({
    where: { sources: { some: { ...live, sourceId: { startsWith: FOUND } }, none: { ...live, sourceId: { startsWith: LISTING } } } },
    select: { id: true, sources: { where: { sourceId: { startsWith: FOUND } }, select: { sourceId: true } } },
  });
  const upcoming = found.flatMap(({ id, sources }) => (byId.has(id) ? [{ c: byId.get(id)!, artists: sources.map((s) => artistOf(s.sourceId)) }] : []));
  const links = await prisma.artistConcert.findMany({
    where: { artistId: { in: upcoming.flatMap((f) => f.artists) } },
    select: { artistId: true, concertId: true, concert: { select: { sources: { where: { sourceId: { startsWith: FOUND } }, select: { sourceId: true } } } } },
  });
  const pairs: [Stored, Stored][] = [];
  for (const { c, artists } of upcoming) {
    for (const { artistId, concertId, concert } of links) {
      const other = byId.get(concertId);
      if (!other || other === c || !artists.includes(artistId) || other.countryId !== c.countryId || other.dateStart > c.dateEnd || other.dateEnd < c.dateStart) continue;
      if (!concert.sources.some((s) => artistOf(s.sourceId) === artistId)) pairs.push([c, other]);
    }
  }
  return pairs;
}

type Playing = { headliner?: { id: number; name: string }; show: Show };

const describe = (c: Stored) =>
  `#${c.id} ${concertDayKey(c.dateStart)} "${c.eventName}" at ${c.venue || '?'}, ${c.city.originalCity} (${c.eventUrl})`;

// -- the checks: each returns one line per finding --------------------------------

async function badCountryCodes(): Promise<string[]> {
  const countries = await prisma.country.findMany({ orderBy: { name: 'asc' }, select: { name: true, code: true } });
  return countries
    .filter(({ code }) => code.length !== 2 || code !== code.toLowerCase() || !resolveCountry(code))
    .map(({ name, code }) => `${name}: "${code}"`);
}

/** Two concerts of one day, in one city or at one venue: are they one show? */
function lookAlike(a: Playing, b: Playing): boolean {
  if (a.headliner && a.headliner.id === b.headliner?.id) return samePlace(a.show, b.show);
  return a.show.end === b.show.end && (partOf(a.show, b.show) || partOf(b.show, a.show));
}

async function likelyDuplicates(concerts: Stored[], now: number, signal?: AbortSignal): Promise<string[]> {
  const groups = new Map<string, Stored[]>();
  const into = (key: unknown[], c: Stored) => {
    const k = JSON.stringify(key);
    const group = groups.get(k);
    if (group) group.push(c);
    else groups.set(k, [c]);
  };
  for (const c of concerts) {
    into([c.dateStart, 'city', c.city.cityNormalizedId], c);
    if (!noVenue(c.venue)) into([c.dateStart, 'venue', c.countryId, fold(c.venue)], c);
  }
  const together = [...groups.values()].filter((group) => group.length > 1);
  const found = await besideFound(concerts);
  const shows = await loadShows([...new Set([...together, ...found].flat())], now, signal);
  const alike = new Map<Stored, Set<Stored>>();
  const pair = (a: Stored, b: Stored) => alike.set(a, (alike.get(a) ?? new Set<Stored>()).add(b));
  for (const group of together) {
    group.forEach((a, i) => {
      for (const b of group.slice(i + 1)) {
        const [one, other] = [shows.get(a.id), shows.get(b.id)];
        if (!one || !other || !lookAlike(one, other)) continue; // one was deleted just now
        pair(a, b);
        pair(b, a);
      }
    });
  }
  for (const [a, b] of found) {
    pair(a, b);
    pair(b, a);
  }
  const lines: string[] = [];
  const listed = new Set<Stored>();
  for (const c of concerts) {
    if (listed.has(c) || !alike.has(c)) continue;
    const show = new Set([c]);
    for (const one of show) for (const other of alike.get(one)!) show.add(other); // and what is like one of those
    for (const one of show) listed.add(one);
    lines.push(`${shows.get(c.id)?.headliner?.name ?? 'None'}: ${[...show].sort((a, b) => a.id - b.id).map(describe).join(' | ')}`);
  }
  return lines;
}

function noCoordinates(concerts: Stored[], now: number): string[] {
  const byCity = new Map<string, Stored[]>();
  for (const c of concerts) {
    const { originalCity, latitude, longitude, coordsCheckedAt, createdAt } = c.city;
    const checked = coordsCheckedAt !== null;
    if ((latitude !== null && longitude !== null) || !(checked || now - createdAt > BACKFILL_GRACE)) continue;
    const key = JSON.stringify([originalCity, c.countryId, checked]);
    byCity.set(key, [...(byCity.get(key) ?? []), c]);
  }
  return [...byCity.values()].map((cs) => {
    const why = cs[0].city.coordsCheckedAt !== null ? 'the geocoder does not know it' : 'never looked up';
    return `${cs[0].city.originalCity}: ${why}, ${cs.length} concert(s), e.g. ${describe(cs[0])}`;
  });
}

const NAMED = 3;
/** What an admin could regroup on the Deliveries page, a line for each city. */
const inWrongCity = async (): Promise<string[]> => planRegroup(await storedCities()).changes.map(({ code, name, moves }) => {
  const rest = moves.length - NAMED;
  return `${moves.slice(0, NAMED).map((m) => `${m.spelling} (${code}) in ${m.from}`).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}: should be ${name}`;
});

async function noArtist(concerts: Stored[]): Promise<string[]> {
  const unlinked = new Set((await prisma.concert.findMany({ where: { artists: { none: {} } }, select: { id: true } })).map((c) => c.id));
  return concerts.filter((c) => unlinked.has(c.id)).map(describe);
}

/**
 * dateEnd is midnight UTC of the last day. The source still lists last night's
 * shows, so only more than a whole day late is wrong.
 */
const overBeforeStored = (concerts: Stored[], now: number) =>
  concerts
    .filter((c) => c.createdAt >= c.dateEnd + 2 * DAY && c.createdAt > now - NEWLY_STORED)
    .map((c) => `${describe(c)}, stored ${concertDayKey(c.createdAt)}`);

const farAhead = (concerts: Stored[], now: number) => concerts.filter((c) => c.dateStart > now + FAR_AHEAD).map(describe);

// The report quotes a broken value as it is stored, escaped so that it stays on one line.

const hex = (n: number, digits: number) => n.toString(16).padStart(digits, '0');
const ascii = (s: string) => JSON.stringify(s).replace(/[\x7f-\uffff]/g, (u) => `\\u${hex(u.charCodeAt(0), 4)}`);

function json(v: unknown): string {
  if (typeof v === 'string') return ascii(v);
  if (Array.isArray(v)) return `[${v.map(json).join(', ')}]`;
  if (v && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${ascii(k)}: ${json(x)}`).join(', ')}}`;
  return String(v);
}

function quoted(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  const escaped = s.replace(/\\|[\p{C}\p{Z}]|['"]/gu, (c) => {
    if (c === ' ') return c;
    if (c === "'" || c === '"') return c === quote ? `\\${c}` : c;
    const short = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' }[c];
    if (short) return short;
    const n = c.codePointAt(0)!;
    return n < 0x100 ? `\\x${hex(n, 2)}` : n < 0x10000 ? `\\u${hex(n, 4)}` : `\\U${hex(n, 8)}`;
  });
  return `${quote}${escaped}${quote}`;
}

const cut = (s: string) => Array.from(s).slice(0, 80).join('');

const SPACES = '\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const AROUND = new RegExp(`^[${SPACES}]+|[${SPACES}]+$`, 'g');
/** No host or relative address has these. */
const NOT_IN_A_HOST = new RegExp(`[${SPACES}<>"\\[\\]{}]`);

/** Would a browser open this as a web page? Relative links count from the event page. */
function isWebAddress(href: string, eventUrl: string): boolean {
  let url = urlParts(href);
  if (!url) return false;
  let checked = hostOf(url); // a browser takes spaces and brackets after the host
  if (!url.scheme) { // only then: the event page would lend a missing host
    const page = urlParts(eventUrl);
    if (!page) return false;
    checked = href;
    url = { ...url, scheme: page.scheme, netloc: url.netloc || page.netloc };
  }
  return (url.scheme === 'http' || url.scheme === 'https') && hostOf(url).includes('.') && !NOT_IN_A_HOST.test(checked);
}

/** What is wrong with a stored ticketLinks value, or null. */
export function ticketLinkProblem(raw: string, eventUrl: string): string | null {
  let links: unknown;
  try {
    links = JSON.parse(raw);
  } catch {
    return 'not JSON';
  }
  if (!Array.isArray(links)) return 'not a list';
  for (const link of links as unknown[]) {
    const value = link && typeof link === 'object' && !Array.isArray(link) ? (link as { url?: unknown }).url : link;
    const href = typeof value === 'string' ? value.replace(AROUND, '') : '';
    if (!href) return `no URL in ${cut(json(link))}`;
    if (!isWebAddress(href, eventUrl)) return quoted(cut(href));
  }
  return null;
}

async function badTicketLinks(concerts: Stored[], signal?: AbortSignal): Promise<string[]> {
  const problems = new Map(await inParts(concerts, signal, async (ids) => {
    const links = await prisma.concert.findMany({ where: { id: { in: ids } }, select: { id: true, eventUrl: true, ticketLinks: true } });
    return links.flatMap((c): [number, string][] => {
      const problem = ticketLinkProblem(c.ticketLinks, c.eventUrl);
      return problem ? [[c.id, problem]] : [];
    });
  }));
  return concerts.flatMap((c) => (problems.has(c.id) ? [`${problems.get(c.id)}: ${describe(c)}`] : []));
}

/** `{check: one line per finding}`, every check present. */
export async function findProblems(tag: string, now: number, signal?: AbortSignal): Promise<Record<string, string[]>> {
  signal?.throwIfAborted();
  const total = await prisma.concert.count();
  const concerts = await loadConcerts(now);
  const upcoming = concerts.filter((c) => c.dateEnd + DAY > now);
  console.log(`${tag} Checking ${total} concerts, ${upcoming.length} of them not over yet, `
    + `${upcoming.filter((c) => c.delistedAt !== null).length} of those no longer listed by the source`);
  const checks: [string, () => string[] | Promise<string[]>][] = [
    ['country codes that are not ISO 3166-1 alpha-2', badCountryCodes],
    ['likely duplicates (same day, same city or venue, same headliner or one lineup inside the other)', () => likelyDuplicates(upcoming, now, signal)],
    [`concerts whose pages disagree (another day, or more than ${NEARBY_KM} km apart)`, () => disagreeing(upcoming, now, signal)],
    ['cities to regroup (/admin/ingest)', inWrongCity],
    ['cities without coordinates', () => noCoordinates(upcoming, now)],
    ['concerts without an artist', () => noArtist(upcoming)],
    ['concerts over before they were stored', () => overBeforeStored(concerts, now)],
    ['concerts more than two years ahead', () => farAhead(upcoming, now)],
    ['concerts with a broken ticket link', () => badTicketLinks(upcoming, signal)],
  ];
  const problems: Record<string, string[]> = {};
  for (const [name, check] of checks) {
    signal?.throwIfAborted();
    problems[name] = await check();
  }
  return problems;
}

/**
 * One run of the report: a warning per finding in the log, and what the JobRun row says
 * of it. Throws when the database can't be read, or `signal` says to stop: runTask()
 * makes a FAILED run of that. `examples`: findings to list per check.
 */
export async function checkData(
  tag: string, signal?: AbortSignal, now: number = Math.floor(Date.now() / 1000), examples = 20,
): Promise<RunResult> {
  const found = Object.entries(await findProblems(tag, now, signal)).filter(([, lines]) => lines.length > 0);
  const warn = (line: string) => console.warn(`${tag} ${redact(line)}`);
  for (const [name, lines] of found) {
    warn(`${lines.length} ${name}`);
    for (const line of lines.slice(0, examples)) warn(`  ${line}`);
    if (lines.length > examples) warn(`  ... and ${lines.length - examples} more`);
  }
  if (found.length === 0) {
    console.log(`${tag} Nothing looks wrong`);
    return { outcome: 'DONE', summary: 'nothing looks wrong' };
  }
  // Without what a check's name says in brackets: there is room for it in the log only
  return { outcome: 'DONE', summary: found.map(([name, lines]) => `${lines.length} ${name.split(' (')[0]}`).join(', ') };
}

/** Check what is stored now. null: a run is at it already. */
export function runDataCheck(): Promise<RunResult | null> {
  const tag = jobTag('data-sanity');
  return runTask({ job: 'data-sanity', startedBy: 'schedule', deadlineS: DEADLINE_S, tag }, (signal) => checkData(tag, signal));
}
