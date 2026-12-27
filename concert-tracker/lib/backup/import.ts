/**
 * A backup (./format.ts) into the database, of the same server or of another one (#326): docs/BACKUP.md.
 * Of two states of one thing the one changed later wins, nothing is deleted, and the same file again
 * changes nothing.
 *
 * `dry` goes the same way and only counts: what the user is shown before they say yes.
 *
 * Each step is a transaction of its own that looks up what it needs, so after an import that broke off
 * what is there is right, and the same file completes it.
 *
 * Nobody hears of it: follows and countries are as old as the import, and the concerts it stores older
 * than any follow, so none of it is news (lib/news.ts); one that is gone by now is marked so without a
 * message (lib/delisted.ts). And no mark becomes visible to friends that wasn't. Server only.
 */
import type { Prisma } from '@prisma/client';
import { betweenBatches } from '@/app/api/ingest/worker';
import { countryOf, UnknownCountryError } from '@/lib/addCountry';
import { lastDay, parseDayKey, serverToday } from '@/lib/concertDates';
import { normalizeText } from '@/lib/concertList';
import { artistsLabel } from '@/lib/concertRow';
import { resolveCountry } from '@/lib/countryNames';
import { isMissing, type Coverage } from '@/lib/crawlCoverage';
import { crawlsByCountry } from '@/lib/delisted';
import { MARKS } from '@/lib/duplicates';
import { cityOf, normalizeCity } from '@/lib/ingest/city';
import { writeRecord } from '@/lib/ingest/concert';
import { FOUND, foundBy, foundId, foundOf, isFoundId, placeOf, rowOf, showsBetween } from '@/lib/ingest/evenings';
import { fitted, given, isFound, NO_LINEUP, NO_LISTING, problemOf, type FoundRecord, type ListingRecord } from '@/lib/ingest/record';
import { artistNamed, nothingYet, retell, TRANSACTION } from '@/lib/ingest/retell';
import { saidBy, storeSaid, type StoredSaid } from '@/lib/ingest/said';
import { parseNewsRules, type NewsRules } from '@/lib/newsRules';
import { readStays, storeStays } from '@/lib/trips/stays';
import { readTickets, storeTickets, withEnds } from '@/lib/trips/tickets';
import type { End } from '@/lib/trips/timetable';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import type { Found } from '@/lib/sameEvening';
import { canBeMerged, findShow, fold, isListing, showOf, sourceIdFromUrl } from '@/lib/sameShow';
import { seenAt, standingOf } from '@/lib/standing';
import { match } from '@/lib/spotify/artists';
import { recountPlays } from '@/lib/spotify/count';
import { countNew, storeCollected, storePart, type PlayRow } from '@/lib/spotify/history';
import { parts } from '@/lib/spotify/historyFile';
import { MAX_IDS } from '@/lib/trips/address';
import { MAX_NOTES_BYTES } from '@/lib/trips/saved';
import { SEEN, visaTold } from '@/lib/trips/tell';
import type { BackupArtist, BackupConcert, BackupMark, BackupSource, BackupTrip, ReadBackup } from './format';
import { SETTINGS } from './settings';

type Tx = Prisma.TransactionClient;

export interface LeftOut {
  name: string;
  day: string;
  city: string;
  /** Null: this server doesn't know it, and only an admin's import adds it. */
  why: string | null;
}
/** What an import does, or would do. */
export interface Outcome {
  /** Their keys (./settings.ts). */
  settings: string[];
  countries: number;
  /** `added`: followed now. */
  artists: { added: number; changed: number };
  turnedDown: number;
  concerts: number;
  /** `notes`: so many of the changed ones have another note now. `hidden`: so many are private only here. */
  marks: { added: number; changed: number; notes: number; hidden: number };
  trips: { added: number; changed: number };
  weeks: number;
  plays: number;
  leftOut: { concerts: LeftOut[]; trips: string[]; weeks: number; countries: string[]; unreadable: number };
  /** The artists they follow now will be followed on Spotify too: they have switched that on. */
  toSpotify: boolean;
}

export interface How {
  /** Concerts belong to everybody: only an admin's file adds some. */
  admin: boolean;
  dry: boolean;
  now?: number;
}

/** The ingest is storing pages and doesn't stop. */
export class IngestBusy extends Error {}

const ARTISTS = 100;
const MARKS_AT_ONCE = 200;
const LOOK_UP = 200;
const PLAYS = 5000;
/** So many concerts are stored while the ingest waits. */
const CONCERTS = 10;
const WAIT_FOR_INGEST_MS = 60_000;
/** So many in a row that can't be stored: it isn't them. */
const FAILURES = 3;
/** The one place next/image shows a concert's picture from (next.config.js). */
const IMAGES = 'https://www.concerts-metal.com/images/';

const inParts = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const IN_WORDS: Record<string, string | undefined> = { [NO_LINEUP]: 'nobody is named as playing there', [NO_LISTING]: "it is from a source this server doesn't read" };
const isWeb = (url: string) => URL.canParse(url) && /^https?:$/.test(new URL(url).protocol);
const says = (m: { status: string; notes: string | null }) => m.status !== 'NONE' || !!m.notes?.trim();

/** Throws when it broke off: what was stored until then is right, and the same file completes it. */
export async function importBackup(userId: number, backup: ReadBackup, { admin, dry, now = Math.floor(Date.now() / 1000) }: How): Promise<Outcome> {
  const step = <T>(work: (tx: Tx) => Promise<T>): Promise<T> => retryWrite(() => prisma.$transaction(async (tx) => {
    if (!dry) await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`; // two imports at once wait for each other
    return work(tx);
  }, TRANSACTION));

  const { taken, hide } = await step((tx) => settings(tx, userId, backup, dry, now));
  const countries = await step((tx) => addCountries(tx, userId, backup.countries, dry, now));

  // Before the concerts: an artist gets the name they are followed under, not the one on a bill
  const artists = { added: 0, changed: 0, turnedDown: 0 };
  for (const part of inParts(backup.artists, ARTISTS)) {
    const done = await step((tx) => artistsOf(tx, userId, part, { admin, dry, now }));
    artists.added += done.added;
    artists.changed += done.changed;
    artists.turnedDown += done.turnedDown;
  }

  const catalogue = new Catalogue(backup.concerts);
  const concerts = admin ? await addConcerts(catalogue, backup.concerts, dry, now) : 0;

  // Those that are one concert here come together, in one part
  const ids = await catalogue.idsOf(prisma, backup.marks.map((m) => m.concert));
  const unknown = new Set(backup.marks.filter((m) => !ids.has(m.concert) && says(m)).map((m) => m.concert));
  const found = backup.marks.filter((m) => ids.has(m.concert)).sort((a, b) => ids.get(a.concert)! - ids.get(b.concert)!);
  const marks = { added: 0, changed: 0, notes: 0, hidden: 0 };
  for (let i = 0; i < found.length;) {
    let end = Math.min(i + MARKS_AT_ONCE, found.length);
    while (end < found.length && ids.get(found[end].concert) === ids.get(found[end - 1].concert)) end++;
    const part = found.slice(i, end);
    const done = await step((tx) => marksOf(tx, userId, part, catalogue, hide, dry));
    for (const key of Object.keys(marks) as (keyof typeof marks)[]) marks[key] += done[key];
    i = end;
  }

  const trips = { added: 0, changed: 0 };
  const lostTrips: string[] = [];
  const matched = new Set<number>();
  for (const trip of backup.trips) {
    const done = await step((tx) => oneTrip(tx, userId, trip, catalogue, matched, dry, now));
    if (done.id !== null) matched.add(done.id);
    for (const name of done.unknown) unknown.add(name);
    if (done.what === 'left out') lostTrips.push(trip.name);
    else if (done.what !== 'same') trips[done.what]++;
  }
  const weeks = await step((tx) => addWeeks(tx, userId, backup.weeks, catalogue, dry, now));
  const plays = await addPlays(userId, backup.plays, dry);
  if (!dry) await recountPlays(userId, now);

  return {
    settings: taken, countries: countries.added, artists: { added: artists.added, changed: artists.changed }, turnedDown: artists.turnedDown,
    concerts, marks, trips, weeks: weeks.added, plays,
    leftOut: {
      concerts: [...unknown].map((name) => catalogue.describe(name)).sort((a, b) => a.day.localeCompare(b.day)),
      trips: lostTrips, weeks: weeks.leftOut, countries: countries.unknown, unreadable: backup.unreadable,
    },
    toSpotify: artists.added > 0 && (await prisma.spotifyAccount.count({ where: { userId, pushFollows: true } })) > 0,
  };
}

/** → the keys of those that change, and whether what the file hides from friends would be seen by them here. */
async function settings(tx: Tx, userId: number, { settings: said }: ReadBackup, dry: boolean, now: number): Promise<{ taken: string[]; hide: boolean }> {
  const stored = new Map((await tx.userSetting.findMany({ where: { userId } })).map((s) => [s.key, s]));
  const here = (key: string): string => JSON.stringify(stored.has(key) ? SETTINGS[key].read(stored.get(key)!.value) : null);
  const taken: string[] = [];
  /** Also where what is stored can't be read: visas of a server that had another secret. */
  const isNewer = (key: string) => here(key) === 'null' || said[key].changedAt > stored.get(key)!.updatedAt;
  /** As it would be stored: what a file says may be spelled in another way. */
  const means = (key: string): string => {
    const text = Object.hasOwn(said, key) ? SETTINGS[key].store(said[key].value) : null;
    return JSON.stringify(text === null ? null : SETTINGS[key].read(text));
  };

  const [HOME, AIRPORTS, RULES, HIDDEN] = ['HOME_CITY', 'DEPARTURE_AIRPORTS', 'NEWS_RULES', 'MAP_PRIVACY_GLOBAL'];
  // The airports go with their home city (lib/homeCity.ts)
  const moves = means(HOME) !== 'null' && means(HOME) !== here(HOME) && isNewer(HOME);
  const sameHome = means(HOME) !== 'null' && means(HOME) === here(HOME);
  if (moves && means(AIRPORTS) === 'null' && stored.has(AIRPORTS)) {
    taken.push(AIRPORTS);
    if (!dry) await tx.userSetting.deleteMany({ where: { userId, key: AIRPORTS } });
  }
  for (const key of Object.keys(said).filter((k) => Object.hasOwn(SETTINGS, k) && means(k) !== 'null').sort()) {
    if (key === AIRPORTS ? !(moves || (sameHome && isNewer(key))) : !isNewer(key)) continue;
    if (key === HIDDEN && here(HIDDEN) === 'true') continue; // friends are never shown more
    let value = SETTINGS[key].store(said[key].value)!;
    let differs = means(key) !== here(key);
    if (key === RULES) {
      const mine = rulesOf(stored.get(RULES)?.value);
      value = JSON.stringify(withChannels(JSON.parse(value), mine));
      differs = value !== JSON.stringify(mine);
    }
    if (differs) taken.push(key);
    if (dry) continue;
    const row = { value, valueType: SETTINGS[key].valueType, updatedAt: said[key].changedAt };
    await tx.userSetting.upsert({ where: { userId_key: { userId, key } }, update: row, create: { userId, key, ...row, createdAt: now } });
  }
  return { taken, hide: means(HIDDEN) === 'true' && here(HIDDEN) !== 'true' && !taken.includes(HIDDEN) };
}

function rulesOf(stored: string | undefined): NewsRules | null {
  try {
    return parseNewsRules(JSON.parse(stored ?? 'null'));
  } catch {
    return null;
  }
}
/** The chat connected here stays switched on. With it, the file's bell may stand for a chat there (./settings.ts), so it switches none on here. */
const withChannels = (said: NewsRules, mine: NewsRules | null): NewsRules =>
  mine?.telegram ? { ...said, telegram: true, bell: said.bell && mine.bell } : said;

async function addCountries(tx: Tx, userId: number, codes: string[], dry: boolean, now: number): Promise<{ added: number; unknown: string[] }> {
  const mine = new Set((await tx.userActiveCountry.findMany({ where: { userId }, select: { country: { select: { code: true } } } })).map((c) => c.country.code.toLowerCase()));
  const unknown: string[] = [];
  let added = 0;
  for (const said of codes) {
    let country = await tx.country.findUnique({ where: { code: said }, select: { id: true, code: true } }); // ISO may not know it
    const code = (country?.code ?? resolveCountry(said)?.code)?.toLowerCase();
    if (!code) unknown.push(said.toUpperCase());
    if (!code || mine.has(code)) continue;
    mine.add(code); // two codes may be one country
    added++;
    if (dry) continue;
    country ??= (await countryOf(tx, code)).country;
    // As old as this import: concerts that are here already are no news
    await tx.userActiveCountry.create({ data: { userId, countryId: country.id, createdAt: now, updatedAt: now } });
  }
  return { added, unknown };
}

interface Numbers { playcount: number; playcount12month: number; playcountAt: number }
interface Standing {
  follow: { favorite: boolean; viaSpotify: boolean; updatedAt: number } | null;
  /** Last.fm's. Null: none. */
  numbers: Numbers | null;
  turnedDown: boolean;
}

async function artistsOf(tx: Tx, userId: number, part: BackupArtist[], { admin, dry, now }: Required<How>): Promise<{ added: number; changed: number; turnedDown: number }> {
  const ids = await artistIds(tx, part, admin, dry, now);
  const theirs = { userId, artistId: { in: ids.filter((id) => id > 0) } };
  const follows = new Map((await tx.userArtist.findMany({ where: theirs })).map((f) => [f.artistId, f]));
  const kept = new Map((await tx.unfollowedPlays.findMany({ where: theirs })).map((k) => [k.artistId, k]));
  const turnedDown = new Set((await tx.artistHint.findMany({ where: { ...theirs, dismissed: true } })).map((h) => h.artistId));

  // Two entries may be one artist here
  const all = new Map<number, Standing>();
  for (const id of ids) {
    const [f, k] = [follows.get(id), kept.get(id)];
    // Without a time they are as old as their row (lib/spotify/count.ts)
    const own: Numbers | null = f && (f.playcount > 0 || f.playcount12month > 0) ? { playcount: f.playcount, playcount12month: f.playcount12month, playcountAt: f.playcountAt ?? f.updatedAt } : null;
    all.set(id, { follow: f ? { favorite: f.favorite, viaSpotify: f.viaSpotify, updatedAt: f.updatedAt } : null, numbers: newest(own, k), turnedDown: turnedDown.has(id) });
  }
  for (const [i, { follow, lastfm, turnedDown: down }] of part.entries()) {
    const is = all.get(ids[i])!;
    if (follow && !is.follow) is.follow = { favorite: follow.favorite, viaSpotify: follow.viaSpotify, updatedAt: follow.changedAt };
    else if (follow && is.follow) {
      is.follow.viaSpotify &&= follow.viaSpotify; // followed by hand on one of the two: "Delete everything" of Spotify leaves them
      if (follow.changedAt > is.follow.updatedAt) Object.assign(is.follow, { favorite: follow.favorite, updatedAt: follow.changedAt });
    }
    if (lastfm && (lastfm.plays > 0 || lastfm.year > 0)) is.numbers = newest(is.numbers, { playcount: lastfm.plays, playcount12month: lastfm.year, playcountAt: lastfm.at });
    is.turnedDown ||= down;
  }

  const done = { added: 0, changed: 0, turnedDown: 0 };
  const fresh: Prisma.UserArtistCreateManyInput[] = [];
  for (const [artistId, { follow, numbers, turnedDown: down }] of all) {
    const [f, k] = [follows.get(artistId), kept.get(artistId)];
    const key = { userId_artistId: { userId, artistId } };
    if (follow) {
      if (!f) {
        done.added++;
        fresh.push({ userId, artistId, ...follow, ...numbers, createdAt: now }); // as old as this import: their concerts are no news
      } else {
        const data = { ...follow, ...numbers };
        const differs = (Object.keys(data) as (keyof typeof data)[]).filter((field) => data[field] !== f[field]);
        if (differs.some((field) => field === 'favorite' || field === 'playcount' || field === 'playcount12month')) done.changed++;
        if (!dry && differs.length > 0) await tx.userArtist.update({ where: key, data });
      }
      if (!dry && k) await tx.unfollowedPlays.delete({ where: key }); // on the follow now
    } else if (numbers && !same(numbers, k)) {
      done.changed++;
      if (!dry) await tx.unfollowedPlays.upsert({ where: key, update: numbers, create: { userId, artistId, ...numbers } });
    }
    if (down && !turnedDown.has(artistId)) {
      done.turnedDown++;
      if (!dry) await tx.artistHint.upsert({ where: key, update: { dismissed: true }, create: { userId, artistId, dismissed: true, createdAt: now } });
    }
  }
  if (!dry) await tx.userArtist.createMany({ data: fresh });
  return done;
}

const same = (a: Numbers, b: Numbers | undefined) => b !== undefined && a.playcount === b.playcount && a.playcount12month === b.playcount12month && a.playcountAt === b.playcountAt;
/** Read later: Last.fm counted on. */
const newest = (a: Numbers | null, b: Numbers | null | undefined): Numbers | null => {
  const last = a && b ? (b.playcountAt > a.playcountAt ? b : a) : a ?? b;
  return last ? { playcount: last.playcount, playcount12month: last.playcount12month, playcountAt: last.playcountAt } : null;
};

/** Ours by name, else by MBID, else a new one. `dry`: one we don't have gets a number below zero. */
async function artistIds(tx: Tx, part: BackupArtist[], admin: boolean, dry: boolean, now: number): Promise<number[]> {
  const named = await match(part.map(({ name }) => ({ id: '', name })), tx);
  const mbids = part.flatMap(({ mbid }, i) => (named[i] === null && mbid ? [mbid] : []));
  // Any other MBID may be a stranger's (#64)
  const renamed = new Map((await tx.artist.findMany({ where: { mbid: { in: mbids }, mbidSource: 'musicbrainz' }, select: { id: true, mbid: true } })).map((a) => [a.mbid!.toLowerCase(), a.id]));
  const ids: number[] = [];
  const made = new Map<string, number>();
  for (const [i, { name, mbid }] of part.entries()) {
    const ours = named[i];
    let id = ours && ours !== 'namesake' ? ours.id : (mbid ? renamed.get(mbid) : undefined) ?? made.get(normalizeText(name));
    if (id === undefined && dry) id = -1 - i;
    // Of two names in the file that are one to the database, the first is there by now
    id ??= (await tx.artist.findFirst({ where: { name }, select: { id: true } }))?.id;
    // Everybody gets this artist: an MBID counts only from an admin, else MusicBrainz is asked (lib/metadata)
    id ??= (await tx.artist.create({ data: { name, ...(admin && mbid && { mbid, mbidSource: 'musicbrainz' }), createdAt: now, updatedAt: now }, select: { id: true } })).id;
    made.set(normalizeText(name), id);
    ids.push(id);
  }
  return ids;
}

/** The file's concerts, and which of the database's each one is. */
class Catalogue {
  private readonly byName: Map<string, BackupConcert>;
  /** Those that a real import would store, with numbers no concert has. */
  readonly coming = new Map<string, number>();
  /** Why one can't be stored. */
  readonly problems = new Map<string, string>();

  /** By everybody who plays. */
  private byArtist: Map<string, BackupConcert[]> | null = null;

  constructor(concerts: BackupConcert[]) {
    this.byName = new Map(concerts.map((c) => [c.name, c]));
  }

  /** Where else the file has the artist on these days: other shows, not this one in other words (FoundRecord). */
  also({ name, listing }: BackupConcert, artist: string): BackupConcert['listing'][] {
    if (this.byArtist === null) {
      this.byArtist = new Map();
      for (const c of this.byName.values()) {
        for (const who of new Set(c.listing.performers.map(fold))) this.byArtist.set(who, [...(this.byArtist.get(who) ?? []), c]);
      }
    }
    const last = (l: BackupConcert['listing']) => l.date_end ?? l.date_start;
    return (this.byArtist.get(fold(artist)) ?? []).filter((c) => c.name !== name).map((c) => c.listing)
      .filter((l) => l.date_start <= last(listing) && last(l) >= listing.date_start);
  }

  /** By the numbers of its listings, as the ingest does, also of one that was merged into another; else by what it says: this server may have the show from elsewhere. */
  async idsOf(db: Tx, names: string[]): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    for (const part of inParts([...new Set(names)].map((name) => this.byName.get(name)!), LOOK_UP)) {
      const numbers = part.map((c) => numbersOf(c));
      const sources = new Map((await db.concertSource.findMany({ where: { sourceId: { in: numbers.flat() } }, select: { sourceId: true, concertId: true } })).map((s) => [s.sourceId, s.concertId]));
      for (const [i, { name }] of part.entries()) {
        const listed = numbers[i].find((n) => sources.has(n));
        if (listed) found.set(name, sources.get(listed)!);
      }
      for (const same of [sameShows, sameFound]) for (const [name, id] of await same(db, part.filter((c) => !found.has(c.name)), this)) found.set(name, id);
      for (const { name } of part) if (!found.has(name) && this.coming.has(name)) found.set(name, this.coming.get(name)!);
    }
    return found;
  }

  describe(name: string): LeftOut {
    const { listing } = this.byName.get(name)!;
    return { name: given(listing.event_name) ?? artistsLabel(listing.performers), day: listing.date_start, city: listing.city, why: this.problems.get(name) ?? null };
  }
}

const numbersOf = ({ listing, sources }: BackupConcert): string[] => [...new Set([listing.event_url, ...sources.map((s) => s.url)].flatMap((url) => sourceIdFromUrl(url) ?? []))];

/**
 * Those of them that are a show this server has, by the ingest's own rules (lib/sameShow.ts): the same days, city and
 * artists, and no other venue. One that no listing has a number for may have got another venue since: then it is the only
 * one of its page with that headliner on that day in that city.
 */
async function sameShows(db: Tx, concerts: BackupConcert[]): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  if (concerts.length === 0) return found;
  const spelled = await db.cityMapping.findMany({ where: { originalCity: { in: concerts.map((c) => c.listing.city) } }, include: { countryObj: { select: { code: true } } } });
  const named = await db.cityNormalized.findMany({ where: { normalizedCity: { in: concerts.map((c) => normalizeCity(c.listing.city)) } }, include: { country: { select: { code: true } } } });
  const cities = new Map([
    ...named.map((c) => [`${c.country.code} ${c.normalizedCity}`, c.id] as const),
    ...spelled.map((c) => [`${c.countryObj.code} ${c.originalCity}`, c.cityNormalizedId] as const),
  ]);
  const shows = concerts.flatMap((c) => {
    const { city, country } = c.listing;
    const cityId = cities.get(`${country} ${city}`) ?? cities.get(`${country} ${normalizeCity(city)}`);
    if (cityId === undefined) return [];
    const { dateStart: start, dateEnd, venue, performers } = saidBy(c.listing);
    const show = showOf({ start, end: dateEnd ?? start, cityId, venue, performers, sourceId: sourceIdFromUrl(c.listing.event_url), listings: numbersOf(c) });
    return [{ name: c.name, show, pages: numbersOf(c).length ? [] : [c.listing.event_url, ...c.sources.map((s) => s.url)] }];
  });
  if (shows.length === 0) return found;
  const there = (await db.concert.findMany({
    where: { dateStart: { in: shows.map((s) => s.show.start) }, cityMapping: { cityNormalizedId: { in: shows.map((s) => s.show.cityId) } } }, orderBy: { id: 'asc' },
    include: { cityMapping: true, sources: { select: { sourceId: true, eventUrl: true } } },
  })).map((c) => ({ ...c, show: showOf({
    start: c.dateStart, end: c.dateEnd, cityId: c.cityMapping.cityNormalizedId, venue: c.venue, performers: c.performers,
    sourceId: sourceIdFromUrl(c.eventUrl), listings: c.sources.map((s) => s.sourceId),
  }) }));
  const stored = there.filter(canBeMerged);
  for (const { name, show, pages } of shows) {
    const i = findShow(show, stored.map((s) => s.show));
    if (i !== null) {
      found.set(name, stored[i].id);
      continue;
    }
    const onPage = there.filter((c) => c.show.start === show.start && c.show.cityId === show.cityId
      && c.show.lineup[0] === show.lineup[0] && [c, ...c.sources].some((s) => pages.includes(s.eventUrl)));
    if (onPage.length === 1) found.set(name, onPage[0].id);
  }
  return found;
}

/** What a search has found of it: what still holds, else what did. */
function askedAbout(c: BackupConcert) {
  const all = c.sources.filter((s): s is BackupSource & { artist: string; said: StoredSaid } => s.artist !== null && s.said !== null);
  const there = all.filter((s) => s.goneAt === null);
  return there.length > 0 ? there : all;
}

/**
 * Those of them that no listing has, and that are a show this server has, as an answer of a search finds it
 * (lib/ingest/found.ts): also one that its own search has found to be in another city since.
 */
async function sameFound(db: Tx, concerts: BackupConcert[], file: Catalogue): Promise<Map<string, number>> {
  const all = new Map<string, number>();
  for (const c of concerts.filter((c) => numbersOf(c).length === 0)) {
    const answers: { found: Found; artistId: number; elsewhere: number[] }[] = [];
    for (const { artist, said } of askedAbout(c)) {
      const found = await foundOf(db, artist, said);
      const artistId = (await db.artist.findFirst({ where: { name: artist }, select: { id: true } }))?.id ?? 0;
      if (found) answers.push({ found, artistId, elsewhere: await elsewhere(db, file, c, found) });
    }
    let id: number | null = null;
    for (const { found, artistId, elsewhere } of answers) {
      id ??= placeOf(found, artistId, (await showsBetween(db, found.countryId, found)).filter((s) => !elsewhere.includes(s.cityId)));
    }
    // In another city only when nobody who plays is where the file says
    for (const { found, artistId, elsewhere } of answers) id ??= (await rowOf(db, found, await rowsOf(db, artistId), elsewhere))?.concertId ?? null;
    if (id !== null) all.set(c.name, id);
  }
  return all;
}

/** The cities where the file has the artist on these days, too, but for this one. */
async function elsewhere(db: Tx, file: Catalogue, concert: BackupConcert, { artist, cityId }: Found): Promise<number[]> {
  const ids: number[] = [];
  for (const other of file.also(concert, artist)) ids.push((await foundOf(db, artist, other))?.cityId ?? cityId);
  return ids.filter((id) => id !== cityId);
}

/**
 * What this server's writer makes the concert of: the listing it follows, else another one it has, else what a search
 * has found. The others are added to it afterwards.
 */
function firstOf(concert: BackupConcert): { record: ListingRecord | FoundRecord; seenAt: number; source?: BackupSource } {
  const { listing, seenAt, sources } = concert;
  if (sourceIdFromUrl(listing.event_url)) return { record: asTaken(listing), seenAt };
  const number = sources.find((s) => s.said && sourceIdFromUrl(s.url));
  const answers = askedAbout(concert);
  const source = number ?? answers.find((s) => s.url === listing.event_url) ?? answers[0];
  if (!source) return { record: asTaken(listing), seenAt };
  return { record: asTaken({ event_url: source.url, ...source.said!, ...(!number && { artist: source.artist!, pages: source.pages }) }), seenAt: source.seenAt, source };
}

/** → how many this server didn't have. Those it has stay as they are: its own crawls know better. */
async function addConcerts(catalogue: Catalogue, all: BackupConcert[], dry: boolean, now: number): Promise<number> {
  const known = await catalogue.idsOf(prisma, all.map((c) => c.name));
  const missing: BackupConcert[] = [];
  for (const c of all) {
    if (known.has(c.name)) continue;
    const problem = isWeb(c.listing.event_url) ? problemOf(firstOf(c).record) : 'its address is none';
    const country = problem || (await prisma.country.count({ where: { code: c.listing.country } })) > 0 || resolveCountry(c.listing.country) !== null;
    if (problem || !country) {
      catalogue.problems.set(c.name, problem === null ? 'nobody knows its country' : IN_WORDS[problem] ?? problem);
      continue;
    }
    missing.push(c);
    if (dry) catalogue.coming.set(c.name, -missing.length);
  }
  if (dry || missing.length === 0) return missing.length;

  const crawls = await crawlsByCountry(now);
  let added = 0;
  let failures = 0;
  for (const part of inParts(missing, CONCERTS)) {
    await inTurn(async () => {
      for (const c of part) {
        try {
          added += Number(await retryWrite(() => prisma.$transaction((tx) => addConcert(tx, catalogue, c, crawls.get(c.listing.country) ?? [], now), TRANSACTION)));
          failures = 0;
        } catch (e) {
          const code = (e as { code?: unknown }).code;
          console.error(`[backup] ${c.listing.event_url} not stored: ${typeof code === 'string' ? code : (e as Error).name}`); // no more: what Prisma says has the values in it
          if (!(e instanceof UnknownCountryError) && ++failures >= FAILURES) throw e;
          catalogue.problems.set(c.name, "it couldn't be stored");
        }
      }
    });
  }
  return added;
}

/** Nothing else keeps two writers from storing one show twice (lib/sameShow.ts), so not beside a page that is being stored. */
async function inTurn(work: () => Promise<void>): Promise<void> {
  const until = Date.now() + WAIT_FOR_INGEST_MS;
  while (!(await betweenBatches(work))) {
    if (Date.now() > until) throw new IngestBusy();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** False: it is here by now, or was as another posting of the same show. */
async function addConcert(tx: Tx, catalogue: Catalogue, concert: BackupConcert, crawls: Coverage[], now: number): Promise<boolean> {
  const { name, listing, goneAt, sources } = concert;
  const find = async () => (await catalogue.idsOf(tx, [name])).get(name);
  if ((await find()) !== undefined) return false;
  const first = firstOf(concert);
  const country = (await tx.country.findUnique({ where: { code: listing.country }, select: { name: true } }))?.name ?? listing.country; // ISO may not know its code
  const search = isFound(first.record) ? first.record : null;
  if (search) {
    // Where its city was unknown nothing could be compared, and the writer would take the file for a newer answer
    await cityOf(tx, search.city, country, []);
    if ((await find()) !== undefined) return false;
  }
  const { created, source: own } = await writeRecord(tx, { ...first.record, country, ...(search && { also: catalogue.also(concert, search.artist) }) }, first.seenAt);
  const { concertId: id } = await tx.concertSource.findUniqueOrThrow({ where: { sourceId: own! }, select: { concertId: true } });
  const added = new Set([own!]);
  for (const source of sources) {
    const { url, said: text, since, seenAt: lastSeenAt, goneAt: gone, artist, pages } = source;
    const record = text && asTaken({ event_url: url, ...text });
    // A band's tour page is the page of each day of a festival: not by its address
    const sourceId = search && source === first.source ? own : sourceIdFromUrl(url) ?? (record && artist !== null ? await freeRow(tx, catalogue, concert, artist, record, added) : null);
    if (!sourceId) continue;
    added.add(sourceId);
    const data = {
      firstSeenAt: since, goneAt: gone, ...(record && { said: storeSaid(saidBy(record), record) }),
      ...(isFoundId(sourceId) && { pages: JSON.stringify(pages.length > 0 ? pages : [url]) }),
    };
    await tx.concertSource.upsert({ where: { sourceId }, update: sourceId === own ? data : {}, create: { sourceId, concertId: id, eventUrl: url, lastSeenAt, ...data } });
  }
  await retell(tx, id, nothingYet());
  if (!created) return false; // it says what it said, or what the ingest makes of the two

  const stored = await tx.concert.findUniqueOrThrow({ where: { id }, select: { dateStart: true, cityMapping: { select: { cityNormalizedId: true } }, sources: true } });
  let delistedAt = goneAt;
  if (stored.dateStart >= serverToday(now)) {
    // What lib/delisted.ts would find out within the hour, and tell everybody who has marked it
    const missing = (s: (typeof stored.sources)[number]) => isListing(s.sourceId) && isMissing(crawls, { dateStart: stored.dateStart, lastSeenAt: seenAt(s) });
    const standing = standingOf(stored.sources.map((s) => (s.goneAt === null && missing(s) ? { ...s, goneAt: now } : s)), now);
    delistedAt = standing === 'on' ? null : standing === 'gone' ? goneAt ?? now : goneAt;
    const again = delistedAt !== null && await tx.concert.count({
      where: { id: { not: id }, dateStart: stored.dateStart, delistedAt: null, cityMapping: stored.cityMapping, artists: { some: { artist: { concerts: { some: { concertId: id } } } } } },
    });
    if (again) delistedAt = null;
  }
  // Older than any follow: news to nobody. Its own day would keep it from being merged (canBeMerged)
  await tx.concert.update({ where: { id }, data: { createdAt: 0, updatedAt: concert.seenAt, delistedAt } });
  await tx.artistConcert.updateMany({ where: { concertId: id }, data: { createdAt: 0 } });
  return true;
}

/** All that this server's search has found of an artist. */
const rowsOf = (db: Tx, artistId: number) => db.concertSource.findMany({
  where: { sourceId: { startsWith: `${FOUND}${artistId}:` } }, orderBy: { sourceId: 'asc' }, select: { sourceId: true, said: true, concertId: true, wrongAt: true },
});

/**
 * A row for what a search has found of the artist. Null: this server has one of theirs for these days, and its own search
 * knows better. Not one that was `added` just now, or that is of another show in the file.
 */
async function freeRow(tx: Tx, file: Catalogue, concert: BackupConcert, artist: string, said: ListingRecord, added: Set<string>): Promise<string | null> {
  const id = await artistNamed(tx, artist, nothingYet());
  const { dateStart: start, dateEnd } = saidBy(said);
  const found = await foundOf(tx, artist, said);
  const others = found ? await elsewhere(tx, file, concert, found) : [];
  const rows = await rowsOf(tx, id);
  for (const row of rows.filter((r) => !added.has(r.sourceId))) {
    const theirs = await foundBy(tx, row);
    if (theirs && !others.includes(theirs.cityId) && theirs.start <= (dateEnd ?? start) && theirs.end >= start) return null;
  }
  for (let nth = 1; ; nth++) {
    const sourceId = foundId(id, said.date_start!, nth);
    if (!rows.some((r) => r.sourceId === sourceId)) return sourceId;
  }
}

/** With texts that fit, no picture from elsewhere and no link that is none. */
const asTaken = <R extends ListingRecord>(listing: R): R => fitted({
  ...listing,
  image_url: listing.image_url?.startsWith(IMAGES) ? listing.image_url : null,
  organizer_url: listing.organizer_url && isWeb(listing.organizer_url) ? listing.organizer_url : null,
}).record;

/** `hide`: what the file hides from friends altogether they would see here, so each mark that is new to them is private. */
async function marksOf(tx: Tx, userId: number, part: BackupMark[], catalogue: Catalogue, hide: boolean, dry: boolean): Promise<Outcome['marks']> {
  const ids = await catalogue.idsOf(tx, part.map((m) => m.concert));
  const groups = new Map<number, BackupMark[]>();
  for (const m of part) {
    const id = ids.get(m.concert);
    if (id !== undefined) groups.set(id, [...(groups.get(id) ?? []), m]);
  }
  const stored = new Map((await tx.userConcert.findMany({ where: { userId, concertId: { in: [...groups.keys()] } } })).map((m) => [m.concertId, m]));
  const done = { added: 0, changed: 0, notes: 0, hidden: 0 };
  const fresh: Prisma.UserConcertCreateManyInput[] = [];
  for (const [concertId, group] of groups) {
    const said = together(group);
    const { createdAt, updatedAt } = said;
    const mine = stored.get(concertId);
    if (!mine) {
      const isPrivate = said.private || hide;
      if (says(said) || said.private) done.added++;
      if (isPrivate && !said.private) done.hidden++;
      fresh.push({ userId, concertId, status: said.status, notes: said.notes, isPrivate, createdAt, updatedAt });
      continue;
    }
    const newer = updatedAt > mine.updatedAt;
    const [first, second] = newer ? [said, mine] : [mine, said];
    const reveals = hide && mine.status === 'NONE' && first.status !== 'NONE'; // friends don't see one that says nothing
    const data = {
      status: first.status, notes: first.notes?.trim() ? first.notes : second.notes?.trim() ? second.notes : mine.notes,
      isPrivate: mine.isPrivate || said.private || reveals, // whatever is newer: any click on a mark makes it so
      createdAt: Math.min(createdAt, mine.createdAt), updatedAt: Math.max(updatedAt, mine.updatedAt),
    };
    const differs = (Object.keys(data) as (keyof typeof data)[]).filter((field) => data[field] !== mine[field]);
    if (differs.some((field) => field === 'status' || field === 'notes' || field === 'isPrivate')) done.changed++;
    if (differs.includes('notes') && mine.notes?.trim()) done.notes++;
    if (reveals && !mine.isPrivate && !said.private) done.hidden++;
    if (!dry && differs.length > 0) await tx.userConcert.update({ where: { id: mine.id }, data });
  }
  if (!dry) await tx.userConcert.createMany({ data: fresh });
  return done;
}

/** Marks of what is one concert here, as when two are merged (lib/duplicates.ts). */
function together(group: BackupMark[]): BackupMark {
  if (group.length === 1) return group[0];
  const newest = group.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  const notes = [...new Set(group.map((m) => m.notes?.trim()).filter(Boolean))].join('\n\n') || null;
  return {
    concert: newest.concert,
    status: MARKS[Math.max(...group.map((m) => MARKS.indexOf(m.status)))],
    notes: notes && Buffer.byteLength(notes) > MAX_NOTES_BYTES ? newest.notes : notes,
    private: group.some((m) => m.private),
    createdAt: Math.min(...group.map((m) => m.createdAt)), updatedAt: newest.updatedAt,
  };
}

/**
 * Which trip it is, the moment it was saved tells. `matched`: those that other trips of the file are. The
 * newer one says how it is called, when it is and what they want to be told, but its concerts are added: one
 * may be missing there only because that server didn't know it.
 *
 * It is planned here now: what this server knew before is no news for it, nor where its concerts are today.
 */
async function oneTrip(tx: Tx, userId: number, trip: BackupTrip, catalogue: Catalogue, matched: Set<number>, dry: boolean, now: number): Promise<{ id: number | null; what: 'added' | 'changed' | 'same' | 'left out'; unknown: string[] }> {
  const names = trip.concerts.map((c) => c.concert);
  const ids = await catalogue.idsOf(tx, [...names, ...trip.turnedDown]);
  const concerts = new Map<number, boolean>();
  for (const { concert, must } of trip.concerts) if (ids.has(concert)) concerts.set(ids.get(concert)!, must || (concerts.get(ids.get(concert)!) ?? false));
  if (concerts.size === 0 && names.length > 0) return { id: null, what: 'left out', unknown: names };
  const unknown = [...names, ...trip.turnedDown].filter((name) => !ids.has(name));

  const { name, notes, createdAt, updatedAt } = trip;
  const days = { dayOut: parseDayKey(trip.out)!, dayBack: parseDayKey(trip.back)! };
  const { visa: remindVisa, gone: remindGone, near: remindNear, price: remindPrice } = trip.tells;
  const tells = { remindVisa, remindGone, remindNear, remindPrice };
  const rowsOf = async (list: Map<number, boolean>) =>
    (await tx.concert.findMany({ where: { id: { in: [...list.keys()] } }, select: { id: true, dateStart: true, cityMappingId: true } }))
      .map((c) => ({ concertId: c.id, must: list.get(c.id)!, knownDay: c.dateStart, knownCityId: c.cityMappingId }));
  /** What they were told, and don't want in it, for a trip with these concerts. */
  const toldOf = (its: Map<number, boolean>): { what: string; at: number; day: number | null }[] => {
    const turnedDown = [...new Set(trip.turnedDown.flatMap((name) => ids.get(name) ?? []))].filter((id) => !its.has(id));
    return [
      ...turnedDown.map((id) => ({ what: `${SEEN}${id}`, at: now, day: null })),
      ...trip.visaTold.map((v) => ({ what: visaTold(v.days, parseDayKey(v.by)!), at: now, day: parseDayKey(v.by)! })),
    ];
  };

  const { tickets, stays } = await chosenOf(tx, trip);

  // Two can be saved in one second
  const then = (await tx.trip.findMany({ where: { userId, createdAt }, include: { concerts: true, told: { select: { what: true } } }, orderBy: { id: 'asc' } })).filter((t) => !matched.has(t.id));
  const mine = then.find((t) => t.name === name && t.dayOut === days.dayOut && t.dayBack === days.dayBack) ?? then[0];
  if (!mine) {
    if (dry) return { id: null, what: 'added', unknown };
    const { id } = await tx.trip.create({ data: { userId, name, notes, tickets, stays, ...days, ...tells, createdAt, updatedAt, newSince: now, concerts: { create: await rowsOf(concerts) } }, select: { id: true } });
    await tx.tripTold.createMany({ data: toldOf(concerts).map((t) => ({ tripId: id, ...t })), skipDuplicates: true });
    return { id, what: 'added', unknown };
  }

  const newer = updatedAt > mine.updatedAt;
  const before = new Map(mine.concerts.map((c) => [c.concertId, c.must]));
  const after = new Map(before);
  const all = await tx.concert.findMany({ where: { id: { in: [...before.keys(), ...concerts.keys()] } }, select: { id: true, dateStart: true, dateEnd: true } });
  const its = new Map(all.map((c) => [c.id, { from: c.dateStart, to: lastDay(c) }]));
  // One that isn't in it was unknown here until now, unless they took it out. The plan here may be another one by now
  const isOut = (id: number) => mine.told.some((t) => t.what === `${SEEN}${id}`);
  const fits = (id: number) => {
    const { from, to } = its.get(id)!;
    return from >= mine.dayOut && to <= mine.dayBack && [...after.keys()].every((o) => its.get(o)!.to < from || its.get(o)!.from > to);
  };
  for (const [id, must] of concerts) if (newer || (!after.has(id) && !isOut(id) && fits(id))) if (after.has(id) || after.size < MAX_IDS) after.set(id, must);
  const added = new Map([...after].filter(([id]) => !before.has(id)));
  const other = [...before].filter(([id, must]) => after.get(id) !== must).map(([id]) => id);
  const is = { name: mine.name, notes: mine.notes, dayOut: mine.dayOut, dayBack: mine.dayBack, remindVisa: mine.remindVisa, remindGone: mine.remindGone, remindNear: mine.remindNear, remindPrice: mine.remindPrice, tickets: storeTickets(readTickets(mine.tickets)), stays: storeStays(readStays(mine.stays)) };
  const will = newer ? { name, notes: notes ?? mine.notes, tickets: tickets ?? is.tickets, stays: stays ?? is.stays, ...days, ...tells } : is;
  const told = toldOf(after).filter((t) => !mine.told.some((m) => m.what === t.what));
  // Deleted here less than a day ago: it is in the file, so it comes back, as it would tomorrow
  const changed = added.size > 0 || other.length > 0 || told.length > 0 || mine.deletedAt !== null || (Object.keys(is) as (keyof typeof is)[]).some((field) => is[field] !== will[field]);
  const planned = added.size > 0 || is.dayOut !== will.dayOut || is.dayBack !== will.dayBack || (will.remindNear && !is.remindNear);
  if (!dry && (changed || newer)) {
    await tx.trip.update({ where: { id: mine.id }, data: {
      ...will, updatedAt: Math.max(updatedAt, mine.updatedAt), deletedAt: null, ...(planned && { newSince: now }), ...(changed && { version: { increment: 1 } }),
    } });
    // Those that stay keep what the user knows of them: one that has moved is still to be told
    for (const concertId of other) await tx.tripConcert.update({ where: { tripId_concertId: { tripId: mine.id, concertId } }, data: { must: after.get(concertId) } });
    await tx.tripConcert.createMany({ data: (await rowsOf(added)).map((r) => ({ tripId: mine.id, ...r })) });
    await tx.tripTold.deleteMany({ where: { tripId: mine.id, what: { in: [...added.keys()].map((id) => `${SEEN}${id}`) } } });
    await tx.tripTold.createMany({ data: told.map((t) => ({ tripId: mine.id, ...t })), skipDuplicates: true });
  }
  return { id: mine.id, what: changed ? 'changed' : 'same', unknown };
}

/** What is chosen for its ways, and what was paid for housing, as it is stored; without that for a city nobody knows here. */
async function chosenOf(tx: Tx, { tickets = [], stays = [] }: BackupTrip): Promise<{ tickets: string | null; stays: string | null }> {
  const cities = [...tickets.flatMap((t) => t.legs.flatMap((l) => [l.start, l.end])).filter((e) => e !== 'home'), ...stays.map((s) => s.city)];
  if (cities.length === 0) return { tickets: null, stays: null };
  const known = await tx.cityMapping.findMany({ where: { originalCity: { in: cities.map((c) => c.city) } }, include: { countryObj: { select: { code: true } } } });
  const numberOf = ({ city, country }: { city: string; country: string }): number | null => known.find((c) => c.originalCity === city && c.countryObj.code === country)?.cityNormalizedId ?? null;
  return {
    tickets: storeTickets(withEnds(tickets, (end): End | null => (end === 'home' ? end : numberOf(end)))),
    stays: storeStays(stays.flatMap((s) => { const city = numberOf(s.city); return city ? [{ ...s, city, from: parseDayKey(s.from)!, to: parseDayKey(s.to)! }] : []; })),
  };
}

/** Those that are over say nothing any more (lib/trips/suggestions.ts). */
async function addWeeks(tx: Tx, userId: number, weeks: ReadBackup['weeks'], catalogue: Catalogue, dry: boolean, now: number): Promise<{ added: number; leftOut: number }> {
  const today = serverToday(now);
  const coming = weeks.map((w) => ({ dayBack: parseDayKey(w.back)!, concerts: w.concerts })).filter((w) => w.dayBack >= today);
  const ids = await catalogue.idsOf(tx, coming.flatMap((w) => w.concerts));
  const stored = await tx.turnedDownWeek.findMany({ where: { userId, dayBack: { gte: today } } });
  const old = stored.flatMap((w) => JSON.parse(w.concertIds) as number[]);
  const merged = new Map((await tx.concertAlias.findMany({ where: { oldId: { in: old } } })).map((a) => [a.oldId, a.concertId]));
  const keyOf = (dayBack: number, list: number[]) => `${dayBack} ${JSON.stringify([...new Set(list)].sort((a, b) => a - b))}`;
  const there = new Set(stored.map((w) => keyOf(w.dayBack, (JSON.parse(w.concertIds) as number[]).map((id) => merged.get(id) ?? id))));
  const done = { added: 0, leftOut: 0 };
  for (const { dayBack, concerts } of coming) {
    const known = concerts.flatMap((name) => ids.get(name) ?? []);
    const key = keyOf(dayBack, known);
    if (known.length === 0) done.leftOut++;
    if (known.length === 0 || there.has(key)) continue;
    there.add(key);
    done.added++;
    if (!dry) await tx.turnedDownWeek.create({ data: { userId, dayBack, concertIds: key.slice(key.indexOf(' ') + 1), createdAt: now } });
  }
  return done;
}

/** A play both servers have collected is one: the same second, or a history file covers it (lib/spotify/history.ts). → how many are new. */
async function addPlays(userId: number, { files, tracks, at, track }: ReadBackup['plays'], dry: boolean): Promise<number> {
  const [fromFile, collected]: [[number, string, string][], PlayRow[]] = [[], []];
  let f = 0;
  for (const [i, playedAt] of at.entries()) {
    const [trackId, artistName, artistId] = tracks[track[i]];
    while (f < files.length && files[f][1] < playedAt) f++;
    if (f < files.length && files[f][0] <= playedAt) fromFile.push([playedAt, `${artistId ?? ''} ${artistName}`, trackId]);
    else collected.push([playedAt, trackId, artistName, artistId]);
  }
  let added = 0;
  for (const part of parts({ plays: fromFile, ranges: files.map(([from, to]) => ({ from, to })) }, PLAYS)) {
    const fresh = await countNew(userId, 'file', part.plays.map(([playedAt, , trackId]) => [playedAt, trackId, '', null]));
    const covered = await prisma.spotifyFileRange.count({ where: { userId, fromAt: { lte: part.from }, toAt: { gte: part.to } } });
    added += fresh;
    if (dry || (fresh === 0 && covered > 0)) continue;
    const who = part.artists.map((key) => ({ id: key.slice(0, key.indexOf(' ')) || null, name: key.slice(key.indexOf(' ') + 1) }));
    await storePart(userId, { ...part, artists: who.map((a) => a.name), artistIds: who.map((a) => a.id) });
  }
  for (const part of inParts(collected, PLAYS)) {
    const fresh = await countNew(userId, 'api', part);
    added += fresh;
    if (!dry && fresh > 0) await storeCollected(userId, part);
  }
  return added;
}
