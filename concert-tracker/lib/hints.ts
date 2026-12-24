/**
 * Artists a user plays a lot on Spotify and doesn't follow, with a concert coming up in their countries
 * (#243), docs/SPOTIFY.md. Worked out when a page asks, from the stored plays and Spotify's own list of
 * whom they listen to most. Only what the user did about one is stored (ArtistHint). Server only.
 */
import { serverToday } from '@/lib/concertDates';
import { normalizeText } from '@/lib/concertList';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { match, type Wanted } from '@/lib/spotify/artists';
import { VARIOUS } from '@/lib/spotify/sources';
import { LONGER } from '@/lib/spotify/top';

const YEAR = 365 * 86_400;
/** "A lot": so many plays in the last 12 months. */
export const LEAST_PLAYS = 10;

export interface Hint {
  artistId: number;
  name: string;
  imageUrl: string | null;
  /** In the last 12 months, as far as they are stored. Fewer than LEAST_PLAYS: they are one of the user's top artists on Spotify. */
  plays: number;
  /** Upcoming ones in the user's countries, and the first of them. */
  concerts: number;
  next: { id: number; dateStart: number; city: string; country: string };
  /** The user hasn't seen it yet. */
  isNew: boolean;
}

/** In Spotify's order, which knows more plays than are stored here, then the most played. */
export async function getHints(userId: number, now: number = Math.floor(Date.now() / 1000)): Promise<Hint[]> {
  const [plays, top] = await Promise.all([
    prisma.spotifyPlay.groupBy({ by: ['artistName', 'artistId'], where: { userId, playedAt: { gt: now - YEAR } }, _count: true }),
    prisma.spotifyTop.findMany({ where: { userId, account: { collectPlays: true } }, orderBy: { place: 'asc' } }),
  ]);
  // The history file doesn't know the IDs. It means the one of that name among the user's top artists, else the one
  // they have played most since, else the one of the last 4 weeks. The last to be set here counts.
  const idOf = new Map<string, string>();
  for (const t of [...top].reverse()) if (t.place > LONGER) idOf.set(normalizeText(t.name), t.spotifyId);
  for (const p of [...plays].sort((a, b) => a._count - b._count)) if (p.artistId) idOf.set(normalizeText(p.artistName), p.artistId);
  for (const t of [...top].reverse()) if (t.place <= LONGER) idOf.set(normalizeText(t.name), t.spotifyId);
  const total = new Map<string, number>();
  for (const { artistName, _count } of plays) total.set(normalizeText(artistName), (total.get(normalizeText(artistName)) ?? 0) + _count);
  const inTop = new Set(top.map((t) => t.spotifyId));
  const wanted: (Wanted & { plays: number; place: number })[] = [
    ...plays
      .map((p) => ({ id: p.artistId ?? idOf.get(normalizeText(p.artistName)) ?? '', name: p.artistName, plays: p._count, place: Infinity }))
      .filter((p) => total.get(normalizeText(p.name))! >= LEAST_PLAYS || inTop.has(p.id)),
    ...top.map((t) => ({ id: t.spotifyId, name: t.name, plays: 0, place: t.place })),
  ].filter(({ name }) => !VARIOUS.test(name));
  if (wanted.length === 0) return [];

  const found = new Map<number, { name: string; plays: number; place: number }>();
  for (const [i, ours] of (await match(wanted)).entries()) {
    if (!ours || ours === 'namesake') continue;
    const before = found.get(ours.id) ?? { name: ours.name, plays: 0, place: Infinity };
    found.set(ours.id, { ...before, plays: before.plays + wanted[i].plays, place: Math.min(before.place, wanted[i].place) });
  }
  const ids = [...found].filter(([, a]) => a.plays >= LEAST_PLAYS || a.place < Infinity).map(([id]) => id);
  const [follows, answers, countries] = await Promise.all([
    prisma.userArtist.findMany({ where: { userId, artistId: { in: ids } }, select: { artistId: true } }),
    prisma.artistHint.findMany({ where: { userId, artistId: { in: ids } } }),
    prisma.userActiveCountry.findMany({ where: { userId }, select: { countryId: true } }),
  ]);
  const seen = new Set(answers.map((a) => a.artistId));
  const out = new Set([...follows, ...answers.filter((a) => a.dismissed)].map((a) => a.artistId));
  const links = await prisma.artistConcert.findMany({
    where: {
      artistId: { in: ids.filter((id) => !out.has(id)) },
      concert: {
        dateEnd: { gte: serverToday(now) }, delistedAt: null,
        ...(countries.length > 0 && { countryId: { in: countries.map((c) => c.countryId) } }), // none chosen: they see all of them
      },
    },
    select: {
      artistId: true, artist: { select: { imageUrl: true } },
      concert: { select: { id: true, dateStart: true, cityMapping: { select: { originalCity: true } }, countryObj: { select: { name: true } } } },
    },
    orderBy: [{ concert: { dateStart: 'asc' } }, { concertId: 'asc' }],
  });
  const hints = new Map<number, Hint>();
  for (const { artistId, artist, concert } of links) {
    const known = hints.get(artistId);
    if (known) known.concerts++;
    else {
      const { name, plays } = found.get(artistId)!;
      const next = { id: concert.id, dateStart: concert.dateStart, city: concert.cityMapping.originalCity, country: concert.countryObj.name };
      hints.set(artistId, { artistId, name, imageUrl: artist.imageUrl, plays, concerts: 1, next, isNew: !seen.has(artistId) });
    }
  }
  // Those without a place come last, by their plays.
  const place = (h: Hint) => Math.min(found.get(h.artistId)!.place, 1000);
  return [...hints.values()].sort((a, b) => place(a) - place(b) || b.plays - a.plays || a.artistId - b.artistId);
}

/** The user has seen these: they aren't announced again. */
export async function sawHints(userId: number, artistIds: number[], now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  const known = await prisma.artist.findMany({ where: { id: { in: artistIds } }, select: { id: true } });
  await retryWrite(() => prisma.artistHint.createMany({ data: known.map(({ id }) => ({ userId, artistId: id, createdAt: now })), skipDuplicates: true }));
}

/** The user isn't interested in this one, or takes that back. */
export async function dismissHint(userId: number, artistId: number, dismissed: boolean, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  if (!(await prisma.artist.findUnique({ where: { id: artistId }, select: { id: true } }))) return;
  await retryWrite(() => prisma.artistHint.upsert({ where: { userId_artistId: { userId, artistId } }, update: { dismissed }, create: { userId, artistId, dismissed, createdAt: now } }));
}
