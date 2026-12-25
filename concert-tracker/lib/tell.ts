/**
 * What a concert shows, out of what each of its sources says (#345). Pure, no database.
 *
 * One source leads. What it says stays as it is, and what it doesn't know is filled from the others, so a
 * concert of concerts-metal.com without a venue gets the one that a band's page names, and the other way
 * round. What belongs together comes from one source: never the hall of one in the city of another.
 *
 * Several listings of concerts-metal.com are postings of one show (#33, #89): the one that is marked speaks
 * for them (leadingOf in lib/sameShow.ts), and the others only fill gaps. Two answers of a search are two
 * artists of one evening: each adds its own.
 *
 * What a page no longer names is taken off again. A listing that is gone still says who plays and where, as
 * nobody has said otherwise, but sells no tickets. When all sources are gone, the concert stays as the last of
 * them left it.
 */
import { storedJson } from '@/lib/ingest/record';
import type { Said } from '@/lib/ingest/said';
import { fold, isListing, noVenue } from '@/lib/sameShow';
import { normalizeTicketLinks } from '@/lib/ticketLinks';

/** The kinds, the one that leads first: a source's id is `<kind>:…`. */
export const ORDER: readonly string[] = ['cm', 'web'];
export const kindOf = (sourceId: string): string => sourceId.slice(0, sourceId.indexOf(':'));

export interface Source {
  sourceId: string;
  /** Its page. Links in `said` may be relative to it. */
  eventUrl: string;
  leads: boolean;
  goneAt: number | null;
  said: Said;
  /** The mapping of the city it names. */
  city: { id: number; countryId: number; cityNormalizedId: number };
}

/** As the columns of Concert are. */
export interface Told {
  eventName: string;
  eventUrl: string;
  dateStart: number;
  dateEnd: number;
  venue: string;
  cityMappingId: number;
  countryId: number;
  postalCode: string | null;
  performers: string;
  imageUrl: string | null;
  organizer: string | null;
  organizerUrl: string | null;
  /** Whole addresses, each once. */
  ticketLinks: string;
}

export interface Telling {
  told: Told;
  leader: Source;
  /** Whose word a field is, where it isn't the leader's: for the log and the concert's page. */
  filled: Partial<Record<'eventName' | 'venue' | 'postalCode' | 'imageUrl' | 'organizer', string>>;
}

const namesOf = (said: Said): string[] => JSON.parse(said.performers) as string[];
const headliner = (said: Said): string => fold(namesOf(said)[0]);

const daysOf = ({ said }: Source) => ({ from: said.dateStart, to: said.dateEnd ?? said.dateStart });
type Days = ReturnType<typeof daysOf>;
const meet = (a: Days, b: Days): boolean => a.from <= b.to && b.from <= a.to;
const spanOf = (all: Days[]): Days => ({ from: Math.min(...all.map((d) => d.from)), to: Math.max(...all.map((d) => d.to)) });

/**
 * Those that count more first. The listings are gone when all of them are: a second one may still be up. Of the answers
 * of a search first those that agree with the listing about the day: when a show was put off, the old row is still there.
 */
function inOrder(sources: Source[], order: readonly string[], isThere: (s: Source) => boolean): Source[] {
  const there = new Set(sources.filter(isThere).map((s) => kindOf(s.sourceId)));
  const listing = sources.filter((s) => isListing(s.sourceId)).sort((a, b) => Number(b.leads) - Number(a.leads))[0];
  const rank = (s: Source): number[] => {
    const kind = kindOf(s.sourceId);
    const at = order.indexOf(kind);
    return [there.has(kind) ? 0 : 1, at < 0 ? order.length : at, listing && !isListing(s.sourceId) && !meet(daysOf(s), daysOf(listing)) ? 1 : 0, s.leads ? 0 : 1];
  };
  const by = sources.map((source) => ({ source, rank: rank(source) }));
  by.sort((a, b) => a.rank.map((n, i) => n - b.rank[i]).find((d) => d !== 0) ?? (a.source.sourceId < b.source.sourceId ? -1 : 1));
  return by.map((s) => s.source);
}

/**
 * The answers of a search that are about the leader's show, and it: those that share a day with it, or with one of these.
 * Two bands may play a festival on days of their own; then what a source that is gone has said of it holds them together.
 */
function ofOneShow(leader: Source, answers: Source[], gone: Source[]): Source[] {
  const its = [leader];
  for (let before = 0; before < its.length; ) {
    before = its.length;
    const days = spanOf(its.map(daysOf));
    const reach = spanOf([days, ...gone.map(daysOf).filter((d) => meet(d, days))]);
    its.push(...answers.filter((s) => !its.includes(s) && meet(daysOf(s), reach)));
  }
  return its;
}

/** Null: there is no source. */
export function tell(sources: Source[], order: readonly string[] = ORDER): Telling | null {
  // Null while one is there: then those without one are. Else those that went last
  const left = sources.some((s) => s.goneAt === null) ? null : Math.max(...sources.map((s) => s.goneAt!));
  const isThere = (s: Source) => s.goneAt === left;
  const [leader, ...others] = inOrder(sources.filter((s) => isListing(s.sourceId) || isThere(s)), order, isThere);
  if (!leader) return null;
  const { said, city } = leader;
  const itsKind = (s: Source) => kindOf(s.sourceId) === kindOf(leader.sourceId);
  // Two bands of one festival, and each page may name only the band's own day: it lasts as long as they say together
  const days = isListing(leader.sourceId) ? [leader] : ofOneShow(leader, others.filter(itsKind), sources.filter((s) => !isThere(s)));
  const from = Math.min(...days.map((s) => s.said.dateStart));
  // A band's page names the first day of a festival, or its own, and no last one
  const to = Math.max(
    ...days.map((s) => s.said.dateEnd ?? s.said.dateStart),
    days.some((s) => s.said.dateEnd !== null) ? from : others.find((s) => s.said.dateStart === from && s.said.dateEnd !== null)?.said.dateEnd ?? from,
  );
  // One of another kind that says another day is wrong or late, and so may be all it says
  const all = [leader, ...others.filter((s) => (itsKind(s) && isListing(s.sourceId)) || meet(daysOf(s), { from, to }))];
  const filled: Telling['filled'] = {};
  /** The first of them that says it. */
  const first = <T>(field: keyof Telling['filled'], from: Source[], what: (s: Source) => T | null): T | null => {
    for (const source of from) {
      const value = what(source);
      if (value === null) continue;
      if (source !== leader) filled[field] = source.sourceId;
      return value;
    }
    return null;
  };

  const sameCity = all.filter((s) => s.city.cityNormalizedId === city.cityNormalizedId);
  // "TBA" of a listing is an answer: the site knows of its other listings. When nobody knows better, it is what is shown
  const answered = isListing(leader.sourceId) && said.venue !== null;
  const venue = first('venue', sameCity.filter((s) => s === leader || !answered || !isListing(s.sourceId)), (s) => (noVenue(s.said.venue) ? null : s.said.venue))
    ?? sameCity.map((s) => s.said.venue).find((v) => v !== null) ?? '';
  const atVenue = sameCity.filter((s) => s === leader || fold(s.said.venue) === fold(venue));

  const speaker = all.find((s) => isListing(s.sourceId)); // one listing for all of them
  const adding = all.filter((s) => !isListing(s.sourceId) || s === speaker);
  // The listing's first, whoever leads: an answer names the artist it was asked about, a listing says who is the
  // headliner. And as it is: it may name two bands that are called the same
  const bill = speaker ? namesOf(speaker.said) : [];
  for (const name of adding.flatMap((s) => namesOf(s.said))) if (!bill.some((n) => fold(n) === fold(name))) bill.push(name);
  // A band's own evening has another organizer than its festival (#135)
  const sameHeadliner = all.filter((s) => s === leader || headliner(s.said) === fold(bill[0]));
  const organizer = first('organizer', sameHeadliner, (s) => s.said.organizer);

  const listed = all.some((s) => isListing(s.sourceId) && isThere(s));
  // Null is no answer, `[]` is one: there are none
  const selling = adding.flatMap((s) => (s !== speaker ? [s] : listed ? all.find((o) => isListing(o.sourceId) && isThere(o) && o.said.ticketLinks !== null) ?? [] : []));
  const offers = new Map<string, { url: string; vendor?: string; price?: string }>();
  for (const s of selling) {
    for (const { url, vendor, price } of normalizeTicketLinks(s.said.ticketLinks, s.eventUrl)) {
      if (!offers.has(url)) offers.set(url, { url, ...(vendor !== null && { vendor }), ...(price !== null && { price }) });
    }
  }

  return {
    leader,
    filled,
    told: {
      eventName: first('eventName', all, (s) => s.said.eventName) ?? bill[0] ?? '',
      eventUrl: leader.eventUrl,
      dateStart: from,
      dateEnd: to,
      venue,
      cityMappingId: city.id,
      countryId: city.countryId,
      postalCode: first('postalCode', atVenue, (s) => s.said.postalCode),
      performers: storedJson(bill),
      imageUrl: first('imageUrl', all, (s) => s.said.imageUrl),
      organizer,
      organizerUrl: sameHeadliner.find((s) => s.said.organizer === organizer && s.said.organizerUrl !== null)?.said.organizerUrl ?? null,
      ticketLinks: storedJson([...offers.values()]),
    },
  };
}
