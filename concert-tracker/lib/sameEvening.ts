/**
 * Which stored show is the one that a search found for one artist (#345)? Two listings of concerts-metal.com are
 * compared by lib/sameShow.ts; here only a part of the bill is known, and city and venue are spelled as
 * some other site spells them. Pure, no database.
 *
 * Measured on the answers of December 2026 (#342): by the same city, venue and headliner only 42% of the
 * shows that were found and stored had been recognised.
 */
import { distanceKm } from '@/lib/distance';
import { fold } from '@/lib/sameShow';

/** A festival ground is often outside the town it is named after. */
const NEARBY_KM = 40;

interface Place {
  countryId: number;
  /** CityNormalized */
  cityId: number;
  /** As it is spelled there. */
  city: string;
  /** Of the city, when it is known. */
  at: { lat: number; lon: number } | null;
  venue: string;
  eventName: string;
}
export interface Evening extends Place {
  start: number;
  end: number;
}
/** What a search says of one artist. */
export interface Found extends Evening {
  artist: string;
}
export interface StoredShow extends Evening {
  /** Folded, headliner first (lineupOf in lib/sameShow.ts). */
  lineup: string[];
  /** A listing of concerts-metal.com names everybody who plays. Answers of a search name only those who were asked about. */
  wholeBill: boolean;
}

/** They say no more than that there is a concert. */
const COMMON = new Set(('the le la les l of am im der die das de du des and und et at in on with for from a an o2 02 club hall halle arena academy '
  + 'open air fest festival live music venue theatre theater teatro centre center zentrum stage salle room park '
  + 'tour tournee world europe european uk ireland germany deutschland france summer winter spring autumn night nights day days show shows concert concerts konzert presents special guest guests support '
  + 'sold out tickets anniversary years tribute metal rock not listed tba tbd tbc').split(' '));

const split = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words that tell a venue or an event from others: no numbers, and not those of the city or of who plays. */
function tellingWords(texts: string[], known: string[]): Set<string> {
  const said = new Set(known.flatMap(split));
  return new Set(texts.flatMap(split).filter((w) => w.length > 2 && !/^\d+$/.test(w) && !COMMON.has(w) && !said.has(w)));
}

const shared = (a: Set<string>, b: Set<string>): number => [...a].filter((w) => b.has(w)).length;

/** The one with the most, null when none has any or two have as many. */
function best(indexes: number[], score: (i: number) => number): number | null {
  const by = indexes.map((i) => ({ i, score: score(i) })).sort((a, b) => b.score - a.score);
  return by.length > 0 && by[0].score > 0 && by[0].score !== by[1]?.score ? by[0].i : null;
}

const near = (a: Place, b: Place): boolean => a.at !== null && b.at !== null && distanceKm(a.at, b.at) <= NEARBY_KM;

const oneEvening = (show: Evening): boolean => show.start === show.end;

/** Is this name in the text, as whole words? "Iron" is in "Iron Fog", too: where that is somebody else, ask about both. */
const names = (text: string, name: string): boolean => name.length > 3 && ` ${split(text).join(' ')} `.includes(` ${split(name).join(' ')} `);

/**
 * The index of the stored show, or null: it is another one, or nobody can tell which.
 *
 * An artist plays once a day in a country, so on one evening the country is enough: in the stored concerts
 * 23 of 20,050 have two, and there the place decides. Not so on the days of a festival: a band plays one on
 * Saturday and a club at the other end of the country on Friday. There the place has to be near, or the name
 * alike: Rock am Ring is in Nürburg for one site and in Andernach for the other. The artist's own name says
 * nothing there: every show of theirs has it.
 *
 * Where the artist isn't on the bill, it is the show of the same day in the same city that is called alike:
 * two bands of one evening may each be known from an answer of its own. The venue counts only there. A listing
 * of concerts-metal.com would have named the artist, and in one house there are often two shows on one evening:
 * 176 of 7,177 stored concerts have another one beside them. So there the event has to be the same.
 */
export function findEvening(found: Found, stored: StoredShow[]): number | null {
  const artist = fold(found.artist);
  const words = tellingWords([found.venue, found.eventName], [found.city, artist]);
  const alikeIn = (i: number, withVenue: boolean) => {
    const { city, venue, eventName, lineup } = stored[i];
    // Half a tour may be on the bill of the festival it stops at
    const others = oneEvening(stored[i]) ? lineup.filter((name) => !names(artist, name)) : [];
    return shared(words, tellingWords([eventName, withVenue ? venue : ''], [city, ...lineup]))
      + (names(eventName, artist) && !lineup.some((name) => names(name, artist)) ? 1 : 0)
      + others.filter((name) => names(found.eventName, name)).length;
  };
  const alike = (i: number) => alikeIn(i, true);
  const thatDay = stored.flatMap((s, i) => (s.countryId === found.countryId && s.start <= found.end && s.end >= found.start ? [i] : []));

  const theirs = thatDay.filter((i) => stored[i].lineup.includes(artist));
  for (const theSame of [
    (i: number) => stored[i].cityId === found.cityId,
    (i: number) => near(stored[i], found),
    (i: number) => alike(i) > 0,
    (i: number) => oneEvening(stored[i]) && oneEvening(found),
  ]) {
    const those = theirs.filter(theSame);
    if (those.length > 0) return those.length === 1 ? those[0] : best(those, alike);
  }
  return best(thatDay.filter((i) => stored[i].cityId === found.cityId), (i) => alikeIn(i, !stored[i].wholeBill));
}
