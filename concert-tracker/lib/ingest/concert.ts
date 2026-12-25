/**
 * One record → its concert, artists and links, in the caller's transaction. A transaction may run more than once
 * (lib/retryWrite.ts): nothing here changes anything outside it, and what there is to say is returned.
 *
 * What a search has found goes to ./found.ts. A listing belongs to the concert that has its number (ConcertSource), else
 * to a stored show that it is another posting of (lib/sameShow.ts, #33, #89, #135), or that a search has found before
 * the crawl did (#345). Else it is a new concert. Never by its address: a band's tour page is the page of all its dates.
 *
 * Here is decided which concert a listing belongs to, and whether it speaks for all the listings of that one. What the
 * concert then shows is ./retell.ts.
 */
import type { CityMapping, Prisma } from '@prisma/client';
import { canBeMerged, findShow, fold, knowsBetter, lineupOf, LISTING, noVenue, showOf, sourceIdFromUrl, type Show } from '@/lib/sameShow';
import { cityOf, leftTown } from './city';
import { artistOf, eveningOf, FOUND, foundBy, placeOf, showsBetween } from './evenings';
import { writeFound } from './found';
import { isFound, NO_LISTING, type FoundRecord, type ListingRecord } from './record';
import { change, newConcert, nothingYet, retell, shownByListings, speakerOf, WITH_SOURCES, type SourceRow, type StoredConcert, type Written } from './retell';
import { keepKnown, plain, readSaid, saidBy, storeSaid, type Said } from './said';

type Tx = Prisma.TransactionClient;
type Shown = Awaited<ReturnType<typeof shownByListings>>;

/** A listing stops being the one a concert follows when the source hasn't shown it for this long. */
const STALE_S = 7 * 86400;
/** Seen closer together than this, two listings may be of one crawl: an interrupted one goes on for up to 6 hours (agent/crawlCheckpoint.js). */
const ONE_CRAWL_S = 6 * 3600;

/** One listing, as it is met now. */
interface Met {
  sourceId: string;
  record: ListingRecord;
  said: Said;
  city: CityMapping;
  show: Show;
  now: number;
}

/** `now`: when the record was scraped. A source seen later than that keeps what was written then. */
export async function writeRecord(tx: Tx, record: ListingRecord | FoundRecord, now: number): Promise<Written> {
  const done = nothingYet();
  await (isFound(record) ? writeFound(tx, record, now, done) : writeListing(tx, record, now, done));
  return done;
}

async function writeListing(tx: Tx, record: ListingRecord, now: number, done: Written): Promise<void> {
  const { event_url: url } = record;
  const sourceId = sourceIdFromUrl(url);
  if (sourceId === null) throw new Error(NO_LISTING);
  done.source = sourceId;
  const city = await cityOf(tx, record.city, record.country, done.log);
  const said = saidBy(record, (why) => done.warnings.push(`Ignored the last day of ${url}: ${why}`));
  const show = showOf({ start: said.dateStart, end: said.dateEnd ?? said.dateStart, cityId: city.cityNormalizedId, venue: said.venue, performers: said.performers, sourceId });
  const met: Met = { sourceId, record, said, city, show, now };

  const known = await tx.concertSource.findUnique({ where: { sourceId }, include: { concert: WITH_SOURCES } });
  if (known && known.lastSeenAt > now) { // a batch that is tried again: the newer data stays
    done.log.push(`Listing ${sourceId} was seen after this record was scraped; keeping the newer data`);
    return;
  }
  let same: { concert: StoredConcert; shown: Shown } | null = null;
  if (known) {
    const { concert } = known;
    const shown = await shownByListings(tx, concert);
    const own = speakerOf(concert, 'cm')!;
    if (own.sourceId === sourceId || !leftTheBill(shown.show, show)) {
      const leads = decides(shown.show, own, known, show);
      if (!leads) {
        const differs = disagreements(shown, met);
        if (differs.length > 0) done.log.push(`Second listing ${sourceId} of concert ${concert.id} '${concert.eventName}' disagrees, kept as it was: ${differs.join('; ')}`);
      }
      await attach(tx, met, concert, known, leads);
      return retell(tx, concert.id, done);
    }
    const gone = `Second listing ${sourceId} is no longer a part of concert ${concert.id} '${concert.eventName}'`;
    same = await findStored(tx, met);
    if (mayAgreeYet(own, known, now) && same?.concert.id !== concert.id) {
      done.log.push(`${gone}: waiting for what the concert's own listing says`); // lastSeenAt stays: since then it says something else
      return;
    }
    done.log.push(`${gone}: looking it up again`);
  }

  same ??= await findStored(tx, met);
  const before = same ? null : await findFoundBefore(tx, met);
  if (same) {
    const { concert, shown } = same;
    const leads = knowsBetter(show, shown.show);
    done.log.push(`Listing ${sourceId} is concert ${concert.id} posted again${leads ? ', and knows more about it' : ''}`);
    await attach(tx, met, concert, known, leads);
    await retell(tx, concert.id, done);
  } else if (before) {
    done.log.push(`Listing ${sourceId} is concert ${before.id}, which a search had found before`);
    await attach(tx, met, before, known, true);
    await retell(tx, before.id, done);
  } else {
    await newConcert(tx, { sourceId, eventUrl: url, lastSeenAt: now, said: await saysNow(tx, met, known) }, city, done);
  }
  if (known && known.concertId !== (same?.concert ?? before)?.id) await retell(tx, known.concertId, done); // without this one
}

/** What the listing has said, all in all: its own words only, for the concert may show another source's. */
async function saysNow(tx: Tx, { record, said, city }: Met, known: { said: string | null } | null): Promise<string> {
  const before = readSaid(known?.said ?? null);
  return storeSaid(before ? keepKnown(saidBy(before), said, await leftTown(tx, before, record, city)) : said, record);
}

/** This listing is one of the concert's from now on, wherever it was before (`known`). `leads`: it speaks for all of them. */
async function attach(tx: Tx, met: Met, concert: StoredConcert, known: SourceRow | null, leads: boolean): Promise<void> {
  const { sourceId, record: { event_url: eventUrl }, now } = met;
  const others = concert.sources.filter((s) => s.sourceId !== sourceId && s.sourceId.startsWith(LISTING) && s.leads).map((s) => s.sourceId);
  if (leads && others.length > 0) await tx.concertSource.updateMany({ where: { sourceId: { in: others } }, data: { leads: false } });
  const data = { concertId: concert.id, eventUrl, said: await saysNow(tx, met, known), leads, lastSeenAt: now, goneAt: null };
  await tx.concertSource.upsert({ where: { sourceId }, create: { sourceId, ...data, firstSeenAt: now }, update: data });
}

/**
 * The stored concert this listing is another posting of, by what the listings say of it. When they were last on a page
 * stays out of it: if this one is new, a page of the same crawl may still bring the other one.
 */
async function findStored(tx: Tx, { show, city }: Met): Promise<{ concert: StoredConcert; shown: Shown } | null> {
  const listed = { sourceId: { startsWith: LISTING } };
  const concerts = await tx.concert.findMany({
    where: {
      sources: { some: listed },
      OR: [
        { dateStart: show.start, dateEnd: show.end, cityMapping: { cityNormalizedId: show.cityId } },
        // What a search has added may have changed its last day
        { countryId: city.countryId, dateStart: { lte: show.end }, dateEnd: { gte: show.start }, sources: { some: { NOT: listed } } },
      ],
    },
    orderBy: { id: 'asc' }, ...WITH_SOURCES,
  });
  const stored = [];
  for (const concert of concerts.filter(canBeMerged)) stored.push({ concert, shown: await shownByListings(tx, concert) });
  const found = findShow(show, stored.map((s) => s.shown.show));
  return found === null ? null : stored[found];
}

/** The concert that a search has found and no listing has now, when this listing is what it found. */
async function findFoundBefore(tx: Tx, { said, show: { start, end }, city }: Met): Promise<StoredConcert | null> {
  const concerts = await tx.concert.findMany({
    where: {
      countryId: city.countryId, dateStart: { lte: end }, dateEnd: { gte: start },
      sources: { some: { sourceId: { startsWith: FOUND }, goneAt: null }, none: { sourceId: { startsWith: LISTING }, goneAt: null } },
    },
    orderBy: { id: 'asc' }, ...WITH_SOURCES,
  });
  if (concerts.length === 0) return null;
  const listing = { ...await eveningOf(tx, said, city), id: 0, lineup: lineupOf(said.performers), wholeBill: true, askedAbout: [] };
  const others = await showsBetween(tx, city.countryId, { start, end });
  // Two shows of one band that day: the one in this city, before one that a page had in another
  const here = (c: StoredConcert) => Number(c.cityMapping.cityNormalizedId === city.cityNormalizedId);
  for (const concert of concerts.sort((a, b) => here(b) - here(a))) {
    for (const row of concert.sources.filter((s) => s.sourceId.startsWith(FOUND) && s.goneAt === null)) {
      const found = await foundBy(tx, row);
      if (found && placeOf(found, artistOf(row.sourceId), [listing, ...others.filter((s) => s.id !== concert.id)]) === listing.id) return concert;
    }
  }
  return null;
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
function leftTheBill({ lineup: bill }: Show, { lineup }: Show): boolean {
  return lineup.length > 0 && bill.length > 0 && lineup[0] !== bill[0] && !within(lineup, bill);
}

/**
 * Has the concert's own listing not been seen since the second one said something else?
 *
 * A name changes on both, and the crawl may reach the second one first: two concerts then. So until
 * the next crawl the concert stays as it is, or for as long as it takes its own listing to count as gone.
 */
const mayAgreeYet = (own: SourceRow, second: SourceRow, now: number): boolean =>
  own.lastSeenAt <= second.lastSeenAt + ONE_CRAWL_S && now - second.lastSeenAt <= STALE_S;

/**
 * Does this listing speak for all of the concert's? `stored` is what they say, `own` the one that spoke for them so far.
 *
 * It takes over when it knows the venue and the others don't, or when the one that spoke was last seen 7 days before
 * this one; but never without a venue from one that knew it for the same day. Nor does a band's own listing
 * of a festival's evening (#135) only because it knows the venue. Of one bill in two orders the later
 * listing takes over, whichever of the two named a new band first. `source` still says when this one was
 * seen before today: after a break in the crawls the old listing of a moved show may only come first,
 * not alone.
 *
 * Another venue is no reason: whether this listing has just learned it, or missed that the other one
 * changed, can't be told. It is logged (disagreements).
 */
function decides(stored: Show, own: SourceRow, source: SourceRow, listing: Show): boolean {
  if (own.sourceId === source.sourceId) return true;
  const part = listing.lineup.length > 0 && within(listing.lineup, stored.lineup);
  const all = within(stored.lineup, listing.lineup);
  if (part && all && listing.start === stored.start && fold(listing.venue) === fold(stored.venue) && knowsBetter(listing, stored)) return true;
  const bandsOwn = part && !all && listing.lineup[0] !== stored.lineup[0];
  if (noVenue(stored.venue) && !noVenue(listing.venue) && !bandsOwn) return true;
  if (noVenue(listing.venue) && !noVenue(stored.venue) && stored.start === listing.start) return false;
  return own.lastSeenAt < source.lastSeenAt - STALE_S;
}

/**
 * What a second listing says differently about the show, for the log. Not the venue's case, a missing
 * venue or a city's spelling: such a pair would be logged on every crawl.
 */
function disagreements({ show, performers, city }: Shown, { said, show: its, city: itsCity }: Met): string[] {
  const end = said.dateEnd ?? (its.start === show.start ? show.end : its.end);
  return [
    ...(its.start !== show.start ? [change('dateStart', show.start, its.start)] : []),
    ...(end !== show.end ? [change('dateEnd', show.end, end)] : []),
    ...(noVenue(its.venue) || plain(show.venue) === plain(its.venue) ? [] : [change('venue', show.venue, its.venue)]),
    ...(show.cityId !== its.cityId ? [`city ${city.originalCity} → ${itsCity.originalCity}`] : []),
    ...(performers !== said.performers ? [change('performers', performers, said.performers)] : []),
  ];
}
