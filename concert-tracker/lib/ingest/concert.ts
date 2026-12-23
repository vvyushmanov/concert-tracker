/**
 * One record of a crawled page → its concert, artists and links, in the caller's transaction. A
 * transaction may run more than once (lib/retryWrite.ts): nothing here changes anything outside it, and
 * what there is to say is returned.
 *
 * A listing belongs to the concert that has its number (ConcertSource), else to the one with its URL
 * (rows from before ConcertSource), else to a stored show that it is another posting of
 * (lib/sameShow.ts, #33, #89, #135). Else it is a new concert.
 */
import { Prisma, type CityMapping, type ConcertSource } from '@prisma/client';
import { concertDayKey } from '@/lib/concertDates';
import { canBeMerged, findShow, fold, knowsBetter, lineupOf, noVenue, showOf, sourceIdFromUrl, type Show } from '@/lib/sameShow';
import { cityOf } from './city';
import { given, parseDay, storedJson, type ListingRecord } from './record';

type Tx = Prisma.TransactionClient;

/** A listing stops being the one a concert follows when the source hasn't shown it for this long. */
const STALE_S = 7 * 86400;
/** Seen closer together than this, two listings may be of one crawl: an interrupted one goes on for up to 6 hours (agent/crawlCheckpoint.js). */
const ONE_CRAWL_S = 6 * 3600;

const STORED = { include: { cityMapping: true, sources: { select: { sourceId: true } } } } satisfies Prisma.ConcertDefaultArgs;
type Stored = Prisma.ConcertGetPayload<typeof STORED>;

/** What a record says of its concert, null where it says nothing. */
type Said = ReturnType<typeof saidBy>;
/** The same with nothing left open. */
type Values = Pick<Stored, keyof Said>;

export interface Written {
  /** "New concert …": what happened, for the log. Nothing changed: nothing. */
  log: string[];
  warnings: string[];
  created: boolean;
  updated: boolean;
  artists: number;
  links: number;
}

const nowSec = () => Math.floor(Date.now() / 1000);

/** `now`: when the record was scraped. A listing seen later than that keeps what was written then. */
export async function writeRecord(tx: Tx, record: ListingRecord, now: number): Promise<Written> {
  const done: Written = { log: [], warnings: [], created: false, updated: false, artists: 0, links: 0 };
  const { concert, owns } = await writeConcert(tx, record, now, done);
  // Only the listing whose word counts brings its line-up. Of another one those that play there are linked
  const bill = owns ? [] : billOf(concert);
  await linkArtists(tx, concert, owns ? record.performers : record.performers.filter((name) => bill.includes(plain(name))), owns, done);
  return done;
}

/** → the concert the listing belongs to, and whether the concert says what this listing says. */
async function writeConcert(tx: Tx, record: ListingRecord, now: number, done: Written): Promise<{ concert: Stored; owns: boolean }> {
  const url = record.event_url;
  const sid = sourceIdFromUrl(url);
  const city = await cityOf(tx, record.city, record.country, done.log);
  const said = saidBy(record, city, done);
  const listing = showOf({
    start: said.dateStart, end: said.dateEnd ?? said.dateStart, cityId: city.cityNormalizedId, venue: said.venue, performers: said.performers, sourceId: sid,
  });

  let source = sid === null ? null : await tx.concertSource.findUnique({ where: { sourceId: sid }, include: { concert: STORED } });
  if (source && source.lastSeenAt <= now) {
    const { concert } = source;
    const own = await ownListing(tx, concert);
    if (own && own.sourceId !== source.sourceId && leftTheBill(concert, listing)) {
      const gone = `Second listing ${sid} is no longer a part of concert ${concert.id} '${concert.eventName}'`;
      if (mayAgreeYet(own, source, now) && (await findStored(tx, listing))?.id !== concert.id) {
        done.log.push(`${gone}: waiting for what the concert's own listing says`); // lastSeenAt stays: since then it says something else
        return { concert, owns: false };
      }
      done.log.push(`${gone}: looking it up again`);
      source = null; // attach() moves it
    }
  }
  if (source) {
    const { concert } = source;
    if (source.lastSeenAt > now) { // a batch that is tried again: the newer data stays
      done.log.push(`Listing ${sid} was seen after this record was scraped; keeping the newer data`);
      return { concert, owns: false };
    }
    const owns = await decides(tx, concert, source, listing);
    await attach(tx, source.sourceId, concert, url, now);
    const values = keepKnown(concert, said, city);
    if (owns) return { concert: await apply(tx, concert, values, url, done), owns };
    const differs = disagreements(concert, values, city);
    if (differs.length > 0) done.log.push(`Second listing ${sid} of concert ${concert.id} '${concert.eventName}' disagrees, kept as it was: ${differs.join('; ')}`);
    return { concert, owns };
  }

  const withUrl = await tx.concert.findFirst({ where: { eventUrl: url }, ...STORED });
  if (withUrl) {
    if (sid) await attach(tx, sid, withUrl, url, now);
    return { concert: await apply(tx, withUrl, keepKnown(withUrl, said, city), url, done), owns: true };
  }

  const same = sid ? await findStored(tx, listing) : null;
  if (sid && same) {
    await attach(tx, sid, same, url, now);
    const owns = knowsBetter(listing, showOfStored(same));
    done.log.push(`Listing ${sid} is concert ${same.id} posted again${owns ? ', and knows more about it' : ''}`);
    return { concert: owns ? await apply(tx, same, keepKnown(same, said, city), url, done) : same, owns };
  }

  const at = nowSec();
  const concert = await tx.concert.create({
    data: {
      ...said, eventUrl: url, eventName: said.eventName ?? '', dateEnd: said.dateEnd ?? said.dateStart, venue: said.venue ?? '', ticketLinks: said.ticketLinks ?? '[]',
      createdAt: at, updatedAt: at,
    },
    ...STORED,
  });
  if (sid) await attach(tx, sid, concert, url, now);
  done.created = true;
  done.log.push(`New concert ${concert.id} '${concert.eventName}': ${record.date_start}, ${concert.venue || 'no venue'}, ${record.city}, ${record.country}`);
  return { concert, owns: true };
}

function saidBy(record: ListingRecord, city: CityMapping, done: Written) {
  const dateStart = parseDay(record.date_start);
  let dateEnd: number | null = null;
  if (given(record.date_end)) {
    try {
      dateEnd = Math.max(dateStart, parseDay(record.date_end));
    } catch (e) { // the first day alone says enough to keep the record
      done.warnings.push(`Ignored the last day of ${record.event_url}: ${(e as Error).message}`);
    }
  }
  return {
    eventName: given(record.event_name),
    dateStart,
    dateEnd,
    venue: given(record.venue),
    cityMappingId: city.id,
    countryId: city.countryId,
    postalCode: given(record.postal_code),
    performers: storedJson(record.performers),
    imageUrl: given(record.image_url),
    organizer: given(record.organizer),
    organizerUrl: given(record.organizer_url),
    ticketLinks: record.ticket_links ? storedJson(record.ticket_links) : null,
  };
}

/** This listing is one of the concert's from now on, wherever it was before. */
async function attach(tx: Tx, sourceId: string, concert: Stored, eventUrl: string, now: number): Promise<void> {
  const data = { concertId: concert.id, eventUrl, lastSeenAt: now };
  await tx.concertSource.upsert({ where: { sourceId }, create: { sourceId, ...data }, update: data });
}

/** A stored concert, to compare a listing with. */
const showOfStored = (c: Stored): Show => showOf({
  start: c.dateStart, end: c.dateEnd, cityId: c.cityMapping.cityNormalizedId, venue: c.venue, performers: c.performers,
  sourceId: sourceIdFromUrl(c.eventUrl), listings: c.sources.map((s) => s.sourceId),
});

/**
 * The stored concert this listing is another posting of. When its listings were last on a page stays
 * out of it: if this one is new, a page of the same crawl may still bring the other one.
 */
async function findStored(tx: Tx, listing: Show): Promise<Stored | null> {
  const thatDay = await tx.concert.findMany({
    where: { dateStart: listing.start, dateEnd: listing.end, cityMapping: { cityNormalizedId: listing.cityId } }, orderBy: { id: 'asc' }, ...STORED,
  });
  const concerts = thatDay.filter(canBeMerged);
  const found = findShow(listing, concerts.map(showOfStored));
  return found === null ? null : concerts[found];
}

/** The listing the concert's eventUrl is of. */
async function ownListing(tx: Tx, concert: Stored): Promise<ConcertSource | null> {
  const sourceId = sourceIdFromUrl(concert.eventUrl);
  return sourceId ? tx.concertSource.findUnique({ where: { sourceId } }) : null;
}

const within = (a: string[], b: string[]) => a.every((name) => b.includes(name));

/**
 * Is a second listing no part of the concert's bill (any more)? (#135)
 *
 * A band's own evening is a listing of the festival's concert only while the festival names
 * everybody it names: else their followers would find neither. The other way round, a festival that
 * named only that band at first may name everybody now: looked up again, it takes over. Under one
 * headliner both stay one show, and another day or venue is no reason either: one of the two may
 * only be late with it (#89).
 */
function leftTheBill(concert: Stored, { lineup }: Show): boolean {
  const bill = lineupOf(concert.performers);
  return lineup.length > 0 && bill.length > 0 && lineup[0] !== bill[0] && !within(lineup, bill);
}

/**
 * Has the concert's own listing not been seen since the second one said something else?
 *
 * A name changes on both, and the crawl may reach the second one first: two concerts then. So until
 * the next crawl the concert stays as it is, or for as long as it takes its own listing to count as gone.
 */
const mayAgreeYet = (own: ConcertSource, second: ConcertSource, now: number): boolean =>
  own.lastSeenAt <= second.lastSeenAt + ONE_CRAWL_S && now - second.lastSeenAt <= STALE_S;

/**
 * Does the concert say what this listing says?
 *
 * It does when the concert's eventUrl is this listing's. It takes over when it knows the venue and the
 * concert has none, or when the concert's own listing was last seen 7 days before this one (or not at
 * all); but never without a venue from one that knew it for the same day. Nor does a band's own listing
 * of a festival's evening (#135) only because it knows the venue. Of one bill in two orders the later
 * listing takes over, whichever of the two named a new band first. `source` still says when this one was
 * seen before today: after a break in the crawls the old listing of a moved show may only come first,
 * not alone.
 *
 * Another venue is no reason: whether this listing has just learned it, or missed that the other one
 * changed, can't be told. It is logged (disagreements).
 */
async function decides(tx: Tx, concert: Stored, source: ConcertSource, listing: Show): Promise<boolean> {
  const own = await ownListing(tx, concert);
  if (own?.sourceId === source.sourceId) return true;
  const stored = showOfStored(concert);
  const part = listing.lineup.length > 0 && within(listing.lineup, stored.lineup);
  const all = within(stored.lineup, listing.lineup);
  if (part && all && listing.start === stored.start && fold(listing.venue) === fold(stored.venue) && knowsBetter(listing, stored)) return true;
  const bandsOwn = part && !all && listing.lineup[0] !== stored.lineup[0];
  if (noVenue(stored.venue) && !noVenue(listing.venue) && !bandsOwn) return true;
  if (noVenue(listing.venue) && !noVenue(stored.venue) && stored.start === listing.start) return false;
  return own === null || own.lastSeenAt < source.lastSeenAt - STALE_S;
}

/** As names and venues are compared where only case doesn't matter. */
const plain = (text: string) => text.toLowerCase().trim();

/**
 * What the record says, and what is stored where it says nothing (#68).
 *
 * Unless what it belongs to has changed: the old hall isn't in the new city, nor the old postal code at
 * the new hall, and the old last day doesn't end the new date. Nor does the organizer of a band's own
 * evening organize the festival it is a part of (#135).
 */
function keepKnown(concert: Stored, said: Said, city: CityMapping): Values {
  const moved = concert.cityMapping.cityNormalizedId !== city.cityNormalizedId;
  const venue = said.venue ?? (moved ? '' : concert.venue);
  const sameHall = !moved && plain(concert.venue) === plain(venue);
  const sameHeadliner = lineupOf(said.performers)[0] === lineupOf(concert.performers)[0];
  const organizer = said.organizer ?? (sameHeadliner ? concert.organizer : null);
  return {
    ...said,
    eventName: said.eventName ?? concert.eventName,
    dateEnd: said.dateEnd ?? (said.dateStart === concert.dateStart ? concert.dateEnd : said.dateStart),
    venue,
    postalCode: said.postalCode ?? (sameHall ? concert.postalCode : null),
    imageUrl: said.imageUrl ?? concert.imageUrl,
    organizer,
    organizerUrl: said.organizerUrl ?? (organizer === concert.organizer ? concert.organizerUrl : null),
    ticketLinks: said.ticketLinks ?? concert.ticketLinks,
  };
}

const changesOf = (concert: Stored, values: Values) => (Object.keys(values) as (keyof Values)[]).filter((field) => concert[field] !== values[field]);

/** Writes what has changed, and the listing's URL. */
async function apply(tx: Tx, concert: Stored, values: Values, url: string, done: Written): Promise<Stored> {
  const changes = changesOf(concert, values);
  const said = changes.map((field) => change(field, concert[field], values[field]));
  const data: Prisma.ConcertUncheckedUpdateInput = Object.fromEntries(changes.map((field) => [field, values[field]]));
  if (concert.eventUrl !== url) {
    const taken = await tx.concert.findFirst({ where: { eventUrl: url, id: { not: concert.id } }, select: { id: true } });
    if (taken) {
      done.warnings.push(`Concert ${concert.id}: not moving eventUrl to ${url}; concert ${taken.id} already has it`);
    } else {
      data.eventUrl = url;
      said.push(`eventUrl → ${url}`);
    }
  }
  if (said.length === 0) return concert;
  const updated = await tx.concert.update({ where: { id: concert.id }, data: { ...data, updatedAt: nowSec() }, ...STORED });
  done.updated = true;
  done.log.push(`Updated concert ${updated.id} '${updated.eventName}': ${said.join('; ')}`);
  return updated;
}

/** One changed field for the log: "venue 'A' → 'B'", "performers +X, -Y". */
function change(field: keyof Values, old: string | number | null, now: string | number | null): string {
  switch (field) {
    case 'dateStart':
    case 'dateEnd':
      return `${field} ${concertDayKey(old as number)} → ${concertDayKey(now as number)}`;
    case 'performers': {
      const [before, after] = [old, now].map((names) => namesIn(names as string));
      const parts = [...after.filter((p) => !before.includes(p)).map((p) => `+${p}`), ...before.filter((p) => !after.includes(p)).map((p) => `-${p}`)];
      return `performers ${parts.join(', ') || 'reordered'}`;
    }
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

const billOf = (concert: Stored) => namesIn(concert.performers).map(plain);

/**
 * What a second listing says differently about the show, for the log. Not the venue's case, a missing
 * venue or a city's spelling: such a pair would be logged on every crawl.
 */
function disagreements(concert: Stored, values: Values, city: CityMapping): string[] {
  return changesOf(concert, values).flatMap((field) => {
    switch (field) {
      case 'venue':
        return plain(concert.venue) === plain(values.venue) || noVenue(values.venue) ? [] : [change(field, concert.venue, values.venue)];
      case 'cityMappingId':
        return concert.cityMapping.cityNormalizedId === city.cityNormalizedId ? [] : [`city ${concert.cityMapping.originalCity} → ${city.originalCity}`];
      case 'dateStart':
      case 'dateEnd':
      case 'performers':
        return [change(field, concert[field], values[field])];
      default:
        return [];
    }
  });
}

/**
 * Links artists to the concert, and stores those that are new.
 *
 * `all`: they are everybody who plays, the headliner first, and the links say the same afterwards (#57):
 * who isn't among them loses the link. Otherwise links are only added, nobody as the headliner.
 */
async function linkArtists(tx: Tx, concert: Stored, names: string[], all: boolean, done: Written): Promise<void> {
  if (names.length === 0) return;
  const now = nowSec();
  const found: number[] = [];
  for (const name of names) {
    const known = await tx.artist.findFirst({ where: { name }, select: { id: true } });
    if (!known) done.artists++;
    found.push((known ?? await tx.artist.create({ data: { name, createdAt: now, updatedAt: now }, select: { id: true } })).id);
  }
  const ids = [...new Set(found)]; // two spellings of one name are one artist
  const links = await tx.artistConcert.findMany({ where: { concertId: concert.id }, include: { artist: { select: { name: true } } }, orderBy: { id: 'asc' } });
  const missing = ids.filter((id) => !links.some((link) => link.artistId === id));
  if (missing.length > 0) {
    await tx.artistConcert.createMany({
      data: missing.map((artistId) => ({ artistId, concertId: concert.id, isPrimary: all && artistId === ids[0], createdAt: now, updatedAt: now })),
    });
  }
  done.links += missing.length;
  if (!all) return;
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
