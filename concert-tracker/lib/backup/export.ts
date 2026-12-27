/**
 * All that is a user's, as a file (#326): docs/BACKUP.md. A new table of the schema that belongs to a
 * user goes in here and into ./import.ts, or on the list below of those that don't; until then
 * tests/backup-complete.test.ts fails.
 *
 * In an order that depends on what is in it alone: the same data makes the same file. Server only.
 */
import type { Prisma } from '@prisma/client';
import { concertDayKey, serverToday } from '@/lib/concertDates';
import { artistOf, isFoundId } from '@/lib/ingest/evenings';
import { readSaid } from '@/lib/ingest/said';
import { prisma } from '@/lib/prisma';
import { leadingOf } from '@/lib/sameShow';
import { seenAt } from '@/lib/standing';
import { readStays } from '@/lib/trips/stays';
import { readTickets, withEnds, type TicketFor } from '@/lib/trips/tickets';
import { SEEN, TELL_FIELD, TELLS, type Tells } from '@/lib/trips/tell';
import { APP, VERSION, type Backup, type BackupArtist, type BackupConcert, type BackupPlays, type BackupEnd, type BackupStay, type BackupTrip } from './format';
import { SETTINGS } from './settings';

/** Tables with a user that aren't in the file, and why. */
export const NOT_EXPORTED: Record<string, string> = {
  Identity: 'a way to sign in',
  GoogleCalendar: 'a connection, with its token',
  CalendarEntry: 'what is in the calendar of that connection',
  DriveBackup: 'a connection, with its token',
  SpotifyAccount: 'a connection, with its token',
  SpotifyTop: 'read from Spotify, and again once it is connected',
  SpotifyFollow: 'what the connection to Spotify has seen there',
  TripFare: 'prices of flights, which are looked up again',
  ConcertPlaylist: 'made in the account of that connection',
  TelegramChat: 'a connection',
  Invite: 'a way into this server',
  Friendship: 'belongs to two',
  Notification: 'said once, about this server',
  SettingAuditLog: 'what admins changed on this server',
  SearchAnswer: 'what a search has cost this server, and for whom it was asked at once',
};

type Tx = Prisma.TransactionClient;

const PAGE = 10_000;
const IDS = 500;

const by = <T>(key: (row: T) => string | number) => (a: T, b: T): number => {
  const [x, y] = [key(a), key(b)];
  return x < y ? -1 : x > y ? 1 : 0;
};
const parseList = (stored: string): unknown[] => {
  try {
    const list: unknown = JSON.parse(stored || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

/** One moment of the database: nothing in the file is newer than something else in it. */
export const exportBackup = (userId: number, now: number = Math.floor(Date.now() / 1000)): Promise<Backup> =>
  prisma.$transaction((tx) => read(tx, userId, now), { isolationLevel: 'RepeatableRead', maxWait: 10_000, timeout: 60_000 });

async function read(tx: Tx, userId: number, now: number): Promise<Backup> {
  const mine = { where: { userId } };
  const stored = await tx.userSetting.findMany(mine);
  const countries = await tx.userActiveCountry.findMany({ ...mine, select: { country: { select: { code: true } } } });
  const marks = await tx.userConcert.findMany(mine);
  const trips = await tx.trip.findMany({ where: { userId, deletedAt: null }, include: { concerts: true, told: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const weeks = await tx.turnedDownWeek.findMany({ where: { userId, dayBack: { gte: serverToday(now) } }, orderBy: { id: 'asc' } });

  // A turned-down week or concert keeps the ids it was stored with, also of a concert that was merged into another since
  const given = weeks.map((w) => parseList(w.concertIds) as number[]);
  const notInTrip = trips.map((t) => t.told.filter((r) => r.what.startsWith(SEEN)).map((r) => Number(r.what.slice(SEEN.length))));
  const merged = new Map((await tx.concertAlias.findMany({ where: { oldId: { in: [...given, ...notInTrip].flat() } } })).map((a) => [a.oldId, a.concertId]));
  const current = (ids: number[]) => [...new Set(ids.map((id) => merged.get(id) ?? id))];
  const inWeeks = given.map(current);
  const turnedDown = notInTrip.map(current);
  const concerts = await concertsOf(tx, [...new Set([...marks.map((m) => m.concertId), ...trips.flatMap((t) => t.concerts.map((c) => c.concertId)), ...inWeeks.flat(), ...turnedDown.flat()])]);
  const nameOf = (id: number) => concerts.get(id)!.name;
  const namesOf = (ids: number[]) => ids.filter((id) => concerts.has(id)).map(nameOf).sort();

  const chosen = await chosenOf(tx, trips);

  return {
    app: APP, version: VERSION, madeAt: now,
    settings: Object.fromEntries(stored.sort(by((s) => s.key)).flatMap(({ key, value: text, updatedAt }) => {
      const value = Object.hasOwn(SETTINGS, key) ? SETTINGS[key].read(text) : null;
      return value === null ? [] : [[key, { value, changedAt: updatedAt }]];
    })),
    countries: countries.map((c) => c.country.code).sort(),
    artists: await artistsOf(tx, userId),
    marks: marks.map((m) => ({ concert: nameOf(m.concertId), status: m.status, notes: m.notes, private: m.isPrivate, createdAt: m.createdAt, updatedAt: m.updatedAt })).sort(by((m) => m.concert)),
    trips: trips.map((t, i): BackupTrip => ({
      name: t.name, notes: t.notes, out: concertDayKey(t.dayOut), back: concertDayKey(t.dayBack),
      concerts: t.concerts.map((c) => ({ concert: nameOf(c.concertId), must: c.must })).sort(by((c) => c.concert)),
      turnedDown: namesOf(turnedDown[i]),
      tells: Object.fromEntries(TELLS.map((k) => [k, t[TELL_FIELD[k]]])) as Tells,
      visaTold: t.told.flatMap(({ what, day }) => (day !== null && what.startsWith('visa:') ? { days: Number(what.split(':')[1]), by: concertDayKey(day) } : [])).sort(by((v) => `${v.by} ${v.days}`)),
      createdAt: t.createdAt, updatedAt: t.updatedAt,
      ...(chosen[i].tickets.length > 0 && { tickets: chosen[i].tickets }), ...(chosen[i].stays.length > 0 && { stays: chosen[i].stays }),
    })),
    weeks: weeks
      .map((w, i) => ({ back: concertDayKey(w.dayBack), concerts: namesOf(inWeeks[i]) }))
      .filter((w) => w.concerts.length > 0).sort(by((w) => `${w.back} ${w.concerts.join(' ')}`)),
    plays: await playsOf(tx, userId),
    concerts: [...concerts.values()].sort(by((c) => c.name)),
  };
}

/** What is chosen for each trip, and what was paid for housing. A city goes by the name one of the trip's concerts has for it, if there is one: that one is known wherever they are. */
async function chosenOf(tx: Tx, trips: { tickets: string | null; stays: string | null; concerts: { knownCityId: number | null }[] }[]): Promise<{ tickets: TicketFor<BackupEnd>[]; stays: BackupStay[] }[]> {
  const lists = trips.map((t) => ({ tickets: readTickets(t.tickets), stays: readStays(t.stays) }));
  const ids = [...new Set(lists.flatMap((l) => [...l.tickets.flatMap((t) => t.legs.flatMap((leg) => [leg.start, leg.end])), ...l.stays.map((s) => s.city)]))].filter((e) => e !== 'home');
  const cities = await tx.cityMapping.findMany({ where: { cityNormalizedId: { in: ids } }, include: { countryObj: { select: { code: true } } }, orderBy: { id: 'asc' } });
  return lists.map(({ tickets, stays }, i) => {
    const nameOf = (city: number): Exclude<BackupEnd, 'home'> | null => {
      const names = cities.filter((c) => c.cityNormalizedId === city);
      const name = names.find((c) => trips[i].concerts.some((o) => o.knownCityId === c.id)) ?? names[0];
      return name ? { city: name.originalCity, country: name.countryObj.code } : null;
    };
    return {
      tickets: withEnds(tickets, (end) => (end === 'home' ? end : nameOf(end))),
      stays: stays.flatMap((s) => { const city = nameOf(s.city); return city ? [{ ...s, city, from: concertDayKey(s.from), to: concertDayKey(s.to) }] : []; }),
    };
  });
}

async function concertsOf(tx: Tx, ids: number[]): Promise<Map<number, BackupConcert>> {
  const found: [id: number, concert: Omit<BackupConcert, 'name'>][] = [];
  for (let i = 0; i < ids.length; i += IDS) {
    const rows = await tx.concert.findMany({
      where: { id: { in: ids.slice(i, i + IDS) } },
      include: { cityMapping: { select: { originalCity: true } }, countryObj: { select: { code: true } }, sources: { orderBy: { sourceId: 'asc' } } },
    });
    // An artist's id is this server's own
    const asked = rows.flatMap((c) => c.sources.flatMap((s) => (isFoundId(s.sourceId) ? [artistOf(s.sourceId)] : [])));
    const names = new Map((await tx.artist.findMany({ where: { id: { in: asked } }, select: { id: true, name: true } })).map((a) => [a.id, a.name]));
    for (const c of rows) {
      const leading = leadingOf(c);
      found.push([c.id, {
        listing: {
          event_url: c.eventUrl, event_name: c.eventName, date_start: concertDayKey(c.dateStart), date_end: concertDayKey(c.dateEnd), venue: c.venue || null,
          city: c.cityMapping.originalCity, country: c.countryObj.code, postal_code: c.postalCode, performers: parseList(c.performers).map(String),
          image_url: c.imageUrl, organizer: c.organizer, organizer_url: c.organizerUrl, ticket_links: parseList(c.ticketLinks),
        },
        seenAt: leading ? seenAt(leading) : c.updatedAt,
        goneAt: c.delistedAt,
        sources: c.sources.map((s) => ({
          url: s.eventUrl, said: readSaid(s.said), since: s.firstSeenAt, seenAt: seenAt(s), goneAt: s.goneAt,
          artist: (isFoundId(s.sourceId) && names.get(artistOf(s.sourceId))) || null, pages: parseList(s.pages ?? '[]').map(String),
        })),
      }]);
    }
  }
  // Its day and address: a tour's page is the page of all its dates. Even one day may have two, which nothing but what they say tells apart
  const times = new Map<string, number>();
  return new Map(found.map(([id, c]) => ({ id, c, text: JSON.stringify(c.listing) })).sort(by((o) => o.text)).map(({ id, c }) => {
    const name = `${c.listing.date_start} ${c.listing.event_url}`;
    times.set(name, (times.get(name) ?? 0) + 1);
    return [id, { name: times.get(name)! > 1 ? `${name} ${times.get(name)}` : name, ...c }];
  }));
}

/** Followed, with old numbers of Last.fm, or turned down when they were suggested. */
async function artistsOf(tx: Tx, userId: number): Promise<BackupArtist[]> {
  const mine = { where: { userId } };
  const select = { name: true, mbid: true, mbidSource: true };
  const follows = await tx.userArtist.findMany({ ...mine, include: { artist: { select } } });
  const kept = await tx.unfollowedPlays.findMany({ ...mine, include: { artist: { select } } });
  const hints = await tx.artistHint.findMany({ where: { userId, dismissed: true }, include: { artist: { select } } });

  const artists = new Map<number, BackupArtist>();
  const entry = (id: number, { name, mbid, mbidSource }: { name: string; mbid: string | null; mbidSource: string | null }): BackupArtist => {
    // Any other MBID may be a stranger's (#64)
    if (!artists.has(id)) artists.set(id, { name, mbid: (mbidSource === 'musicbrainz' && mbid?.toLowerCase()) || null, follow: null, lastfm: null, turnedDown: false });
    return artists.get(id)!;
  };
  for (const f of follows) {
    const artist = entry(f.artistId, f.artist);
    artist.follow = { favorite: f.favorite, viaSpotify: f.viaSpotify, changedAt: f.updatedAt };
    // Without a time they are as old as their row (lib/spotify/count.ts)
    if (f.playcount > 0 || f.playcount12month > 0) artist.lastfm = { plays: f.playcount, year: f.playcount12month, at: f.playcountAt ?? f.updatedAt };
  }
  for (const k of kept) entry(k.artistId, k.artist).lastfm ??= { plays: k.playcount, year: k.playcount12month, at: k.playcountAt };
  for (const h of hints) entry(h.artistId, h.artist).turnedDown = true;
  return [...artists.values()].sort(by((a) => a.name));
}

/** In pages: a history of fifteen years has some hundred thousand. */
async function playsOf(tx: Tx, userId: number): Promise<BackupPlays> {
  const ranges = await tx.spotifyFileRange.findMany({ where: { userId }, orderBy: { fromAt: 'asc' } });
  const plays: BackupPlays = { files: ranges.map((r) => [r.fromAt, r.toAt]), tracks: [], at: [], track: [] };
  const places = new Map<string, number>();
  for (let last = { playedAt: 0, trackId: '' }; ;) {
    const page = await tx.spotifyPlay.findMany({
      where: { userId, OR: [{ playedAt: { gt: last.playedAt } }, { playedAt: last.playedAt, trackId: { gt: last.trackId } }] },
      orderBy: [{ playedAt: 'asc' }, { trackId: 'asc' }], take: PAGE,
    });
    for (const { playedAt, trackId, artistName, artistId } of page) {
      const key = `${trackId} ${artistId} ${artistName}`;
      if (!places.has(key)) places.set(key, plays.tracks.push([trackId, artistName, artistId]) - 1);
      plays.at.push(playedAt);
      plays.track.push(places.get(key)!);
    }
    if (page.length < PAGE) return plays;
    last = page.at(-1)!;
  }
}
