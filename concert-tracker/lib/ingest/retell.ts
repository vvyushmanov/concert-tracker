/**
 * What a concert's sources say → what the concert shows (lib/tell.ts), in the caller's transaction. Whoever writes,
 * moves or ends a source calls retell() after it: nothing else writes these columns of a stored concert, or says who
 * plays there.
 */
import { Prisma, type CityMapping } from '@prisma/client';
import { concertDayKey } from '@/lib/concertDates';
import { resolveCountry } from '@/lib/countryNames';
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { fold, isListing, leadingOf, showOf, type Show } from '@/lib/sameShow';
import { kindOf, tell, type Source, type Told } from '@/lib/tell';
import { cityOf } from './city';
import { artistOf } from './evenings';
import { readSaid, saidBy, storeSaid, type StoredSaid } from './said';

type Tx = Prisma.TransactionClient;

export const WITH_SOURCES = {
  include: { cityMapping: true, countryObj: { select: { name: true, code: true } }, sources: { orderBy: { sourceId: 'asc' } } },
} satisfies Prisma.ConcertDefaultArgs;
export type StoredConcert = Prisma.ConcertGetPayload<typeof WITH_SOURCES>;
export type SourceRow = StoredConcert['sources'][number];

/** What a transaction did. It may run more than once (lib/retryWrite.ts), so its lines are for the log only once it is over. */
export interface Written {
  /** The row of the source the record was of (ConcertSource.sourceId). */
  source: string | null;
  /** "New concert …": what happened. Nothing changed: nothing. */
  log: string[];
  warnings: string[];
  created: boolean;
  updated: boolean;
  artists: number;
  links: number;
  /** The columns that were changed, by concert. */
  changes: Map<number, string[]>;
  /** What became of a record of a search. */
  fate?: Fate;
  /** Of such a record: the artist that was asked about, whom a new link of theirs is news to (ArtistConcert.tellSince), and whether it has just made their source. */
  brought?: { artistId: number; tellSince: number | null; isNewSource: boolean };
}
export interface Fate {
  /** `new`: nobody had the concert. `joined`: a source more of one that others had. `again`: a search had found it before. */
  fate: 'new' | 'joined' | 'again';
  concertId: number;
  sourceId: string;
  changed: string[];
}
export const nothingYet = (): Written => ({ source: null, log: [], warnings: [], created: false, updated: false, artists: 0, links: 0, changes: new Map() });

/** One record of a festival writes a few hundred rows. Prisma's own limit is 5 s. */
export const TRANSACTION = { maxWait: 10_000, timeout: 30_000 };

const nowSec = () => Math.floor(Date.now() / 1000);

/** Of the sources of one kind, the one that speaks for it. */
export function speakerOf({ eventUrl, sources }: Pick<StoredConcert, 'eventUrl' | 'sources'>, kind: string): SourceRow | undefined {
  const rows = sources.filter((s) => kindOf(s.sourceId) === kind);
  return rows.find((s) => s.leads) ?? rows.find((s) => s === leadingOf({ eventUrl, sources })) ?? rows[0];
}

/** The mapping of the city a source names. The concert's own, as nearly always, costs no look. */
async function cityBy(tx: Tx, { city, country }: StoredSaid, { cityMapping, countryObj }: StoredConcert, log: string[]): Promise<CityMapping> {
  const here = country === countryObj.name || resolveCountry(country)?.code === countryObj.code;
  return here && city === cityMapping.originalCity ? cityMapping : cityOf(tx, city, country, log);
}

/** What the concert shows, as if its listing had said it: a release before #345 has written down nothing else. */
const saidOfConcert = (c: StoredConcert): string => storeSaid({ ...c, eventName: c.eventName || null, venue: c.venue || null }, { city: c.cityMapping.originalCity, country: c.countryObj.name });

/** Before a concert's listings go to another one: what the one that speaks for them says is written down with it. */
export async function writeDown(tx: Tx, concert: StoredConcert): Promise<void> {
  const row = speakerOf(concert, 'cm');
  if (row && row.said === null) await tx.concertSource.update({ where: { sourceId: row.sourceId }, data: { said: saidOfConcert(concert) } });
}

/** The concert's sources as tell() takes them. One that has written down nothing is left out, unless it speaks for the listings. */
async function sourcesOf(tx: Tx, concert: StoredConcert, log: string[]): Promise<(Source & { city: CityMapping })[]> {
  const speakers = [...new Set(concert.sources.map((s) => kindOf(s.sourceId)))].map((kind) => speakerOf(concert, kind));
  const sources = [];
  for (const row of concert.sources) {
    const leads = speakers.includes(row);
    const said = readSaid(row.said ?? (leads && isListing(row.sourceId) ? saidOfConcert(concert) : null));
    if (said) sources.push({ ...row, leads, said: saidBy(said), city: await cityBy(tx, said, concert, log) });
  }
  return sources;
}

/** A concert as some of its sources tell it. Null: they say nothing. */
export async function toldBy(tx: Tx, concert: StoredConcert, which: (s: SourceRow) => boolean): Promise<{ told: Told; city: CityMapping } | null> {
  const sources = await sourcesOf(tx, { ...concert, sources: concert.sources.filter(which) }, []);
  const told = tell(sources)?.told;
  return told ? { told, city: sources.find((s) => s.city.id === told.cityMappingId)!.city } : null;
}

/** What the listings alone say of a concert: another listing is compared with that, not with what a search has added. */
export async function shownByListings(tx: Tx, concert: StoredConcert): Promise<{ show: Show; performers: string; city: CityMapping }> {
  const listings = concert.sources.filter((s) => isListing(s.sourceId));
  const { told, city } = (listings.length < concert.sources.length && await toldBy(tx, concert, (s) => isListing(s.sourceId))) || { told: concert, city: concert.cityMapping };
  return {
    city, performers: told.performers,
    show: showOf({
      start: told.dateStart, end: told.dateEnd, cityId: city.cityNormalizedId, venue: told.venue, performers: told.performers,
      sourceId: speakerOf(concert, 'cm')?.sourceId, listings: listings.map((s) => s.sourceId),
    }),
  };
}

/**
 * The concert says what its sources say from now on. The one that speaks for each kind gets the mark
 * (ConcertSource.leads), whichever of the kinds leads.
 */
export async function retell(tx: Tx, id: number, done: Written): Promise<void> {
  const concert = await tx.concert.findUniqueOrThrow({ where: { id }, ...WITH_SOURCES });
  await writeDown(tx, concert);
  const sources = await sourcesOf(tx, concert, done.log);
  const telling = tell(sources);
  if (!telling) return;
  for (const { sourceId, leads } of sources) {
    const row = concert.sources.find((s) => s.sourceId === sourceId)!;
    if (row.leads !== leads) await tx.concertSource.update({ where: { sourceId }, data: { leads } });
  }
  const { told, filled } = telling;
  const changes = (Object.keys(told) as (keyof Told)[]).filter((field) => concert[field] !== told[field]);
  if (changes.length > 0) {
    await tx.concert.update({ where: { id }, data: { ...Object.fromEntries(changes.map((field) => [field, told[field]])), updatedAt: nowSec() } });
    done.updated = true;
    done.changes.set(id, changes);
    const by = (field: keyof Told) => (field in filled ? ` (${filled[field as keyof typeof filled]})` : '');
    done.log.push(`Updated concert ${id} '${told.eventName}': ${changes.map((field) => change(field, concert[field], told[field]) + by(field)).join('; ')}`);
  }
  const listed = sources.filter((s) => isListing(s.sourceId)).flatMap((s) => namesIn(s.said.performers));
  await linkArtists(tx, { id, eventName: told.eventName }, concert.sources, namesIn(told.performers), done, listed);
}

/** The same for those that have several sources, each in a transaction of its own: after a job has found some of them gone, or back. One alone says what it said. */
export async function retellAll(ids: number[], tag: string): Promise<void> {
  if (ids.length === 0) return;
  const shared = await prisma.concertSource.groupBy({ by: ['concertId'], where: { concertId: { in: [...new Set(ids)] } }, having: { concertId: { _count: { gt: 1 } } } });
  for (const { concertId: id } of shared) {
    const done = await retryWrite(() => prisma.$transaction(async (tx) => {
      const written = nothingYet();
      if (await tx.concert.count({ where: { id } })) await retell(tx, id, written);
      return written;
    }, TRANSACTION));
    for (const line of done.log) console.log(`${tag} ${line}`);
  }
}

/** A concert of its own for a show nobody has had yet, and this its source → its id. */
export async function newConcert(tx: Tx, source: Pick<SourceRow, 'sourceId' | 'eventUrl' | 'lastSeenAt'> & { said: string; pages?: string }, city: CityMapping, done: Written): Promise<number> {
  const says = readSaid(source.said)!;
  const { told } = tell([{ ...source, leads: true, goneAt: null, said: saidBy(says), city }])!;
  const at = nowSec();
  const { id } = await tx.concert.create({ data: { ...told, createdAt: at, updatedAt: at }, select: { id: true } });
  await tx.concertSource.upsert({
    where: { sourceId: source.sourceId },
    create: { ...source, concertId: id, leads: true, firstSeenAt: source.lastSeenAt },
    update: { ...source, concertId: id, leads: true, goneAt: null, missedAt: null },
  });
  done.created = true;
  done.log.push(`New concert ${id} '${told.eventName}': ${says.date_start}, ${told.venue || 'no venue'}, ${says.city}, ${says.country}`);
  await linkArtists(tx, { id, eventName: told.eventName }, [{ sourceId: source.sourceId, firstSeenAt: null }], namesIn(told.performers), done);
  return id;
}

/** One changed field for the log: "venue 'A' → 'B'", "performers +X, -Y". */
export function change(field: keyof Told, old: string | number | null, now: string | number | null): string {
  switch (field) {
    case 'dateStart':
    case 'dateEnd':
      return `${field} ${concertDayKey(old as number)} → ${concertDayKey(now as number)}`;
    case 'performers': {
      const [before, after] = [old, now].map((names) => namesIn(names as string));
      const parts = [...after.filter((p) => !before.includes(p)).map((p) => `+${p}`), ...before.filter((p) => !after.includes(p)).map((p) => `-${p}`)];
      return `performers ${parts.join(', ') || 'reordered'}`;
    }
    case 'eventUrl':
      return `eventUrl → ${now}`;
    case 'imageUrl':
    case 'organizerUrl':
    case 'ticketLinks': { // too long to be useful in a log line
      const [had, has] = [old, now].map((v) => !!v && v !== '[]');
      return `${field} ${!has ? 'removed' : !had ? 'added' : 'changed'}`;
    }
    default: {
      const [before, after] = [old, now].map((v) => (typeof v === 'string' ? `'${v.slice(0, 80)}'` : v));
      return `${field} ${before} → ${after}`;
    }
  }
}

/** The names in a stored list as they are spelled there. */
function namesIn(performers: string): string[] {
  try {
    const names: unknown = JSON.parse(performers || '[]');
    return Array.isArray(names) ? names.map(String) : [];
  } catch {
    return [];
  }
}

/** The artist of this name, stored if it is new. */
export async function artistNamed(tx: Tx, name: string, done: Written): Promise<number> {
  const known = await tx.artist.findFirst({ where: { name }, select: { id: true } });
  if (known) return known.id;
  const now = nowSec();
  done.artists++;
  return (await tx.artist.create({ data: { name, createdAt: now, updatedAt: now }, select: { id: true } })).id;
}

/**
 * Links the concert's bill to it, the headliner first, and stores the artists that are new. The links say the same as
 * the bill afterwards (#57): who isn't on it loses the link.
 *
 * Whom a search was asked about is there for as long as its source: a source that moves to the concert it belongs to is no
 * news (lib/news.ts). A new one is, from now on: its page was seen some time ago, and by now a message may have gone out.
 *
 * `listed`: whom a listing has on the bill.
 */
async function linkArtists(tx: Tx, concert: { id: number; eventName: string }, sources: Pick<SourceRow, 'sourceId' | 'firstSeenAt'>[], names: string[], done: Written, listed: string[] = []): Promise<void> {
  if (names.length === 0) return;
  const now = nowSec();
  const ids: number[] = [];
  for (const name of names) {
    const id = await artistNamed(tx, name, done);
    if (!ids.includes(id)) ids.push(id); // two spellings of one name are one artist
  }
  const links = await tx.artistConcert.findMany({ where: { concertId: concert.id }, include: { artist: { select: { name: true } } }, orderBy: { id: 'asc' } });
  const missing = ids.filter((id) => !links.some((link) => link.artistId === id));
  const asked = done.brought;
  if (missing.length > 0) {
    const since = new Map(sources.flatMap((s) => (isListing(s.sourceId) || s.firstSeenAt === null ? [] : [[artistOf(s.sourceId), s.firstSeenAt] as const])));
    await tx.artistConcert.createMany({
      data: missing.map((artistId) => ({
        artistId, concertId: concert.id, isPrimary: artistId === ids[0], updatedAt: now,
        // Who else plays wasn't asked about: nothing says since when their followers could have known
        tellSince: artistId === asked?.artistId ? asked.tellSince : null,
        createdAt: artistId === asked?.artistId && asked.isNewSource ? now : Math.min(now, since.get(artistId) ?? now),
      })),
    });
  }
  done.links += missing.length;
  // Two bands of one tour, both asked about for the first time: what the first one's answer has said of the other isn't news either
  const guest = asked?.isNewSource ? links.find((link) => link.artistId === asked.artistId && link.tellSince === null) : undefined;
  if (guest && asked!.tellSince !== null && !listed.some((name) => fold(name) === fold(guest.artist.name))) {
    await tx.artistConcert.update({ where: { id: guest.id }, data: { tellSince: asked!.tellSince } });
  }
  const left = links.filter((link) => !ids.includes(link.artistId));
  if (left.length > 0) {
    await tx.artistConcert.deleteMany({ where: { id: { in: left.map((link) => link.id) } } });
    done.log.push(`Concert ${concert.id} '${concert.eventName}': left the lineup: ${left.map((link) => link.artist.name).join(', ')}`);
  }
  for (const link of links) {
    const isPrimary = link.artistId === ids[0];
    if (!left.includes(link) && link.isPrimary !== isPrimary) await tx.artistConcert.update({ where: { id: link.id }, data: { isPrimary, updatedAt: now } });
  }
}
