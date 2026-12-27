/**
 * A user's own backup (#326), docs/BACKUP.md: one JSON file with all that is theirs, and what of a file
 * is taken for one. Nothing in it depends on the server that made it: an artist goes by name and MBID, a
 * country by its code, and a concert by a name of its own in the file. Which one it is elsewhere, its listings'
 * numbers say, or its day, city, venue and artists. Days are YYYY-MM-DD, times unix seconds.
 *
 * What the file holds changes in a way an older server would misread: VERSION goes up, and readBackup() still takes the older ones
 * (tests/backup-v1.json, tests/backup-v2.json). Pure functions, no database.
 */
import type { ConcertStatus } from '@prisma/client';
import { parseDayKey } from '@/lib/concertDates';
import type { Money } from '@/lib/currencies';
import { cut } from '@/lib/cut';
import { given, MAX_CHARS, type ListingRecord } from '@/lib/ingest/record';
import type { StoredSaid } from '@/lib/ingest/said';
import { MAX_DAYS, MAX_IDS } from '@/lib/trips/address';
import { MAX_NOTES_BYTES, parseName, parseNotes } from '@/lib/trips/saved';
import { MAX_STAYS, parseStay } from '@/lib/trips/stays';
import { MAX_TICKETS, parseTicket, withEnds, type TicketFor } from '@/lib/trips/tickets';
import { TELLS, type Tells } from '@/lib/trips/tell';

export const APP = 'concert-tracker';
/** 2: a concert has a name of its own, for a tour's page has many (#345), and its sources with what each says. */
export const VERSION = 2;

/** What one source says of a concert (ConcertSource). */
export interface BackupSource {
  /** Its page. The one the concert follows has the address that is in `listing`. */
  url: string;
  /** Null: nobody has written it down. */
  said: StoredSaid | null;
  /** When it first had the concert; null: nobody has written it down. */
  since: number | null;
  seenAt: number;
  /** Since when it is missing there; null while it isn't. */
  goneAt: number | null;
  /** Whom a search was asked about, and all the pages that name the concert. Null: a listing, which has a number in its address. */
  artist: string | null;
  pages: string[];
}
export interface BackupConcert {
  /** What the marks, trips and weeks of the file call it. No two have the same. */
  name: string;
  /** What it shows, as the ingest takes it, with the country's code. */
  listing: ListingRecord;
  /** When the source last showed it. */
  seenAt: number;
  /** Since when the source doesn't list it any more; null while it does. */
  goneAt: number | null;
  /** All of them: elsewhere it may be stored under another one. */
  sources: BackupSource[];
}
export interface BackupMark {
  /** Its `name` in the file. */
  concert: string;
  /** NONE: taken back, or only a note. */
  status: ConcertStatus;
  notes: string | null;
  private: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface BackupArtist {
  name: string;
  mbid: string | null;
  follow: { favorite: boolean; viaSpotify: boolean; changedAt: number } | null;
  /** Last.fm's old play counts, all and of 12 months, and when they were read. What Spotify adds is counted from `plays`. */
  lastfm: { plays: number; year: number; at: number } | null;
  /** They don't want them suggested. */
  turnedDown: boolean;
}
/** One end of a chosen way: where the user lives, or a city as its concerts name it. */
export type BackupEnd = 'home' | { city: string; country: string };
export interface BackupStay {
  city: Exclude<BackupEnd, 'home'>;
  from: string;
  to: string;
  price: Money;
}
export interface BackupTrip {
  name: string;
  notes: string | null;
  out: string;
  back: string;
  concerts: { concert: string; must: boolean }[];
  /** Concerts they don't want in it. */
  turnedDown: string[];
  /** What they want to be told about it. */
  tells: Tells;
  /** They were told, so many days before it, which is the last day to apply for a visa: not once more elsewhere. */
  visaTold: { days: number; by: string }[];
  /** What they chose for its ways (#358); missing: nothing, or the file is from before there was that. */
  tickets?: TicketFor<BackupEnd>[];
  /** What they paid for housing (#391); missing: nothing, or the file is from before there was that. */
  stays?: BackupStay[];
  /** Tells which trip it is on another server. */
  createdAt: number;
  updatedAt: number;
}
export interface BackupPlays {
  /** What the history files from Spotify cover: a play inside is from there, any other one was collected. */
  files: [from: number, to: number][];
  tracks: [id: string, artist: string, artistId: string | null][];
  /** Of every play when, and its track's place in `tracks`: a row for each would take three times the memory. */
  at: number[];
  track: number[];
}
export interface Backup {
  app: typeof APP;
  version: number;
  madeAt: number;
  /** By the key they are stored under (./settings.ts). */
  settings: Record<string, { value: unknown; changedAt: number }>;
  countries: string[];
  artists: BackupArtist[];
  marks: BackupMark[];
  trips: BackupTrip[];
  /** Weeks suggested for a trip that they don't want, by the concerts of those days. */
  weeks: { back: string; concerts: string[] }[];
  plays: BackupPlays;
  /** All that the marks, trips and weeks are about. */
  concerts: BackupConcert[];
}

/** The message is for the user. */
export class NotABackup extends Error {
  readonly name = 'NotABackup';
}

/** What readBackup() makes of a file. */
export interface ReadBackup extends Backup {
  /** Entries nobody can read, which are left out: a file somebody has changed by hand. */
  unreadable: number;
}

/** More than anybody has; each new name becomes an artist for everybody. */
const MAX_ARTISTS = 10_000;
/** The trips page works out each one that is to come. */
const MAX_TRIPS = 500;
const MAX_WEEKS = 1000;
const MAX_LIST = 20_000;
const DAY = 86_400;
const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SPOTIFY_ID = /^[0-9A-Za-z]{22}$/;
/** No play is older: Spotify wasn't there yet. */
const FIRST_PLAY = 1_100_000_000;

type Fields = Record<string, unknown>;
class Unreadable extends Error {}

/** `text`: the file's. Throws NotABackup with what to tell the user. An entry that can't be read is left out, with those that are about it. */
export function readBackup(text: string, now: number = Math.floor(Date.now() / 1000)): ReadBackup {
  let file: Fields;
  try {
    file = JSON.parse(text);
  } catch {
    throw new NotABackup('This is no backup from this app, or it is damaged. Choose the file you downloaded here.');
  }
  if (file?.app !== APP) throw new NotABackup('This is no backup from this app. Choose the file you downloaded here.');
  const { version, madeAt } = file;
  if (Number.isInteger(version) && (version as number) > VERSION) {
    throw new NotABackup('This file is from a newer version of the app than this server has. Update the server first.');
  }
  const damaged = (): never => {
    throw new NotABackup('The file is damaged. Download a new one, or choose an older one.');
  };
  if (!Number.isInteger(version) || (version as number) < 1 || !isTime(madeAt)) damaged();
  if ((madeAt as number) > now + DAY) throw new NotABackup("This file says it was made in the future. Is this server's clock right?");

  /** A change later than the file itself would win over whatever the user does from now on. */
  const latest = Math.min(madeAt as number, now);
  const list = (key: string, most: number): unknown[] => {
    const v = file[key];
    if (!Array.isArray(v)) return damaged();
    if (v.length > most) throw new NotABackup(`The file has more than ${most.toLocaleString('en')} ${key}. That is more than this server takes.`);
    return v;
  };
  let unreadable = 0;
  const each = <T>(entries: unknown[], read: (entry: Entry) => T): T[] => entries.flatMap((v) => {
    try {
      return [read(entryOf(v, latest))];
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      unreadable++;
      return [];
    }
  });

  const saidIn = (l: Entry): StoredSaid => {
    const onPages = l.text('city_on_pages');
    return {
      event_name: l.text('event_name'), date_start: l.day('date_start'), date_end: l.text('date_end'), venue: l.text('venue'),
      city: l.text('city') ?? '', country: l.text('country') ?? '', postal_code: l.text('postal_code'),
      performers: l.get('performers', (v): v is string[] => Array.isArray(v) && v.length <= 1000 && v.every((name) => typeof name === 'string')),
      image_url: l.text('image_url'), organizer: l.text('organizer'), organizer_url: l.text('organizer_url'),
      ticket_links: l.get('ticket_links', (v): v is unknown[] | null => v === null || isList(1000)(v)),
      ...(onPages && { city_on_pages: onPages }),
    };
  };
  const known = new Set<string>();
  const isKnown = (v: unknown): v is string => typeof v === 'string' && known.has(v);
  const concerts = each(list('concerts', MAX_LIST), (c): BackupConcert => {
    const l = entryOf(c.get('listing', isObject), latest);
    const listing = { event_url: l.get('event_url', isAddress), ...saidIn(l) };
    const [seenAt, goneAt] = [c.time('seenAt'), c.timeOrNull('goneAt')];
    // The first version named a concert by its address, and of the other listings it had only theirs
    const old = version === 1;
    const name = old ? listing.event_url : c.get('name', (v): v is string => isText(v) && v !== '' && v.length <= 1000);
    if (known.has(name)) throw new Unreadable();
    const sources = c.get(old ? 'also' : 'sources', isList(100)).map((v) => entryOf(v, latest)).map((s): BackupSource => {
      const said = old ? null : s.get('said', isObjectOrNull);
      // A file from before a search was a source has no artist
      const artist = s.get('artist', (v): v is string | null | undefined => v === undefined || v === null || isText(v)) ?? null;
      const seen = s.time('seenAt');
      return {
        url: s.get('url', isAddress), said: said && saidIn(entryOf(said, latest)),
        since: old ? null : s.timeOrNull('since'), seenAt: seen, artist,
        // A concert that is gone is so by its listings: until #349 a file could say it of the concert alone
        goneAt: (old ? null : s.timeOrNull('goneAt')) ?? (artist === null && goneAt !== null && seen <= goneAt ? goneAt : null),
        pages: s.get('pages', (v): v is string[] | undefined => v === undefined || (isList(100)(v) && v.every(isAddress))) ?? [],
      };
    });
    if (old) sources.unshift({ url: listing.event_url, said: null, since: null, seenAt, goneAt, artist: null, pages: [] });
    known.add(name);
    return { name, listing, seenAt, goneAt, sources };
  });

  if (!isObject(file.settings)) damaged();
  const settings = each(Object.entries(file.settings as Fields).map(([key, v]) => (isObject(v) ? { ...v, key } : v)), (s) =>
    [s.get('key', isText), { value: s.get('value', isAnything), changedAt: s.time('changedAt') }] as const);

  return {
    app: APP, version: version as number, madeAt: madeAt as number, settings: Object.fromEntries(settings), concerts,
    countries: each(list('countries', 300).map((code) => ({ code })), (c) => c.get('code', (v): v is string => typeof v === 'string' && /^[a-z]{2,10}$/i.test(v)).toLowerCase()),
    artists: each(list('artists', MAX_ARTISTS), (a) => {
      const follow = a.get('follow', isObjectOrNull);
      const lastfm = a.get('lastfm', isObjectOrNull);
      const f = follow && entryOf(follow, latest);
      const n = lastfm && entryOf(lastfm, latest);
      return {
        name: a.get('name', isArtistName),
        mbid: a.get('mbid', (v): v is string | null => v === null || (typeof v === 'string' && MBID.test(v))),
        follow: f && { favorite: f.get('favorite', isFlag), viaSpotify: f.get('viaSpotify', isFlag), changedAt: f.time('changedAt') },
        lastfm: n && { plays: n.get('plays', isTime), year: n.get('year', isTime), at: n.time('at') },
        turnedDown: a.get('turnedDown', isFlag),
      };
    }),
    marks: each(list('marks', MAX_LIST), (m) => ({
      concert: m.get('concert', isKnown),
      status: m.get('status', (v): v is ConcertStatus => v === 'NONE' || v === 'INTERESTED' || v === 'GOING'),
      notes: m.get('notes', (v): v is string | null => v === null || (typeof v === 'string' && Buffer.byteLength(v) <= MAX_NOTES_BYTES)),
      private: m.get('private', isFlag), createdAt: m.time('createdAt'), updatedAt: m.time('updatedAt'),
    })),
    trips: each(list('trips', MAX_TRIPS), (t) => {
      const [out, back] = [t.day('out'), t.day('back')];
      const days = (parseDayKey(back)! - parseDayKey(out)!) / DAY;
      const tells = entryOf(t.get('tells', isObject), latest);
      const [name, notes] = [parseName(t.text('name')), parseNotes(t.text('notes'))];
      if (name === null || notes === undefined || days <= 0 || days >= MAX_DAYS) throw new Unreadable(); // as lib/trips/address.ts takes them
      const tickets = t.get('tickets', (v): v is unknown[] | undefined => v === undefined || isList(MAX_TICKETS)(v))?.flatMap(ticketOf);
      const stays = t.get('stays', (v): v is unknown[] | undefined => v === undefined || isList(MAX_STAYS)(v))?.flatMap(stayOf);
      return {
        name, notes, out, back,
        concerts: t.get('concerts', isList(MAX_IDS)).map((v) => entryOf(v, latest)).map((c) => ({ concert: c.get('concert', isKnown), must: c.get('must', isFlag) })),
        turnedDown: t.get('turnedDown', (v): v is string[] => isList(MAX_LIST)(v) && v.every(isKnown)),
        tells: Object.fromEntries(TELLS.map((k) => [k, tells.get(k, isFlag)])) as Tells,
        visaTold: t.get('visaTold', isList(1000)).map((v) => entryOf(v, latest)).map((v) => ({ days: v.get('days', isStage), by: v.day('by') })),
        createdAt: t.time('createdAt'), updatedAt: t.time('updatedAt'), ...(tickets && { tickets }), ...(stays && { stays }),
      };
    }),
    weeks: each(list('weeks', MAX_WEEKS), (w) => ({
      back: w.day('back'), concerts: w.get('concerts', (v): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 1000 && v.every(isKnown)),
    })),
    plays: playsOf(file.plays, latest) ?? damaged(),
    unreadable, // last: counted by now
  };
}

/** Checked like one the browser sends, with a number for each city. One that can't be read costs the trip nothing else. */
function ticketOf(v: unknown): TicketFor<BackupEnd>[] {
  if (!isObject(v) || !Array.isArray(v.legs)) return [];
  const cities: { city: string; country: string }[] = [];
  const numberOf = (end: unknown) => {
    if (!isObject(end) || !isText(end.city) || !isText(end.country)) return end === 'home' ? end : null;
    const { city, country } = end;
    const known = cities.findIndex((c) => c.city === city && c.country === country);
    return known >= 0 ? known + 1 : cities.push({ city, country });
  };
  const ticket = parseTicket({ ...v, legs: v.legs.map((l) => (isObject(l) ? { ...l, start: numberOf(l.start), end: numberOf(l.end) } : l)) });
  return ticket ? withEnds([ticket], (end): BackupEnd => (end === 'home' ? end : cities[end - 1])) : [];
}

/** As a ticket. */
function stayOf(v: unknown): BackupStay[] {
  if (!isObject(v) || typeof v.from !== 'string' || typeof v.to !== 'string') return [];
  const stay = parseStay({ ...v, from: parseDayKey(v.from), to: parseDayKey(v.to) }, (c) => (isObject(c) && isText(c.city) && isText(c.country) ? { city: c.city, country: c.country } : null));
  return stay ? [{ ...stay, from: v.from, to: v.to }] : [];
}

/** All or nothing: they are numbers in a row, and one that is missing moves the others. */
function playsOf(v: unknown, latest: number): BackupPlays | null {
  if (!isObject(v)) return null;
  const { files, tracks, at, track } = v as Record<string, unknown>;
  const isPlay = (t: unknown) => Number.isInteger(t) && (t as number) > FIRST_PLAY && (t as number) <= latest + DAY;
  const isTrack = (t: unknown) => Array.isArray(t) && t.length === 3 && typeof t[0] === 'string' && (t[0] === 'local' || SPOTIFY_ID.test(t[0]))
    && typeof t[1] === 'string' && cut(t[1], MAX_CHARS.performers) === t[1] && (t[2] === null || (typeof t[2] === 'string' && SPOTIFY_ID.test(t[2])));
  const fine = Array.isArray(files) && Array.isArray(tracks) && Array.isArray(at) && Array.isArray(track) && at.length === track.length
    && tracks.every(isTrack) && at.every((t, i) => isPlay(t) && (i === 0 || t >= at[i - 1]))
    && track.every((n) => Number.isInteger(n) && n >= 0 && n < tracks.length)
    // Apart from each other and in order of time, as they are stored
    && files.every((r, i) => Array.isArray(r) && r.length === 2 && isPlay(r[0]) && isPlay(r[1]) && r[0] <= r[1] && (i === 0 || r[0] > files[i - 1][1]));
  return fine ? ({ files, tracks, at, track } as BackupPlays) : null;
}

type Entry = ReturnType<typeof entryOf>;
/** Reads one entry; throws Unreadable for whatever isn't as it should be. */
function entryOf(v: unknown, latest: number) {
  if (!isObject(v)) throw new Unreadable();
  const get = <T>(key: string, ok: (value: unknown) => value is T): T => {
    const value = v[key];
    if (!ok(value)) throw new Unreadable();
    return value;
  };
  return {
    get,
    time: (key: string) => Math.min(get(key, isTime), latest),
    timeOrNull: (key: string) => {
      const value = get(key, (v): v is number | null => v === null || isTime(v));
      return value === null ? null : Math.min(value, latest);
    },
    text: (key: string) => get(key, (value): value is string | null | undefined => value == null || isText(value)) ?? null,
    day: (key: string) => get(key, (value): value is string => isText(value) && isDay(value)),
  };
}

const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isObjectOrNull = (v: unknown): v is Fields | null => v === null || isObject(v);
const isList = (most: number) => (v: unknown): v is unknown[] => Array.isArray(v) && v.length <= most;
const isAnything = (v: unknown): v is unknown => v !== undefined;
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';
const isText = (v: unknown): v is string => typeof v === 'string';
/** Any number that its column takes. */
const isTime = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 2 ** 31;
const isStage = (v: unknown): v is number => isTime(v) && v > 0 && v <= 366;
const isDay = (v: string) => (parseDayKey(v) ?? -1) >= 0 && parseDayKey(v)! < 2 ** 31;
const isAddress = (v: unknown): v is string => isText(v) && given(v) !== null && v.length <= 500;
const isArtistName = (v: unknown): v is string => isText(v) && given(v) !== null && cut(v, MAX_CHARS.performers) === v;
