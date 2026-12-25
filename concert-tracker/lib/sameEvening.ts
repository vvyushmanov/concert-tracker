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
  /** Every spelling of it that is stored: "Munich", "München", "Munchen". */
  cityNames: string[];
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

/** They say nothing about which one it is. */
const FILLERS = new Set(('the le la les l of am im der die das de du des del und and et at in on with for from a an open air fest festival festivals live music musik musique venue '
  + 'tour tournee tourne world europe european uk ireland germany deutschland france winter spring summer autumn fall night nights day days '
  + 'show shows concert concerts konzert presents present special guest guests support headline headliner headlining co farewell final last reunion album release new '
  + 'sold out tickets anniversary years tribute metal rock not listed tba tbd tbc').split(' '));
/** Every town has them. They tell two halls of one house apart, but two houses that both have a "sala" aren't one. */
const KINDS = new Set(('o2 02 club klub clubs hall halle hala arena academy theatre theater teatro teatr zenith centre center centro centrum zentrum cultural kulturhaus kulturzentrum culture '
  + 'house haus maison casa sala salle saal room rooms stage bar pub cafe park parc stadium stadion stade garden square place plaza north south main small big').split(' '));

const split = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words of a venue or an event, without numbers, and those of the city and of who plays. */
const wordsOf = (text: string, known: Set<string>, fillers = FILLERS): Set<string> => new Set(split(text).filter((w) => !/^\d+$/.test(w) && !fillers.has(w) && !known.has(w)));

/**
 * How many telling words two names share, when one of them has none that the other lacks: "Backstage Werk" is
 * "Backstage", and not "Backstage Halle". The very same name counts as well, if it says anything: "The O2", "Wacken Open Air".
 */
function shared(a: string, b: string, known: Set<string>): number {
  const [few, many] = [wordsOf(a, known), wordsOf(b, known)].sort((x, y) => x.size - y.size);
  const telling = [...few].every((w) => many.has(w)) ? [...few].filter((w) => w.length > 2 && !KINDS.has(w)).length : 0;
  const plain = (text: string) => [...wordsOf(text, new Set(), new Set())].join(' ');
  return telling || (plain(a) === plain(b) && wordsOf(a, new Set()).size > 0 ? 1 : 0);
}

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
 * Where the artist isn't on the bill, it is the show of the same day in the same city that is called alike, or
 * whose event is, near by: two bands of one evening may each be known from an answer of its own. The house and
 * the next town count only there, and at a festival, whose bill grows until the last week. A listing of one
 * evening would have named the artist, and in one house there are often two shows at once: 176 of 7,177 stored
 * concerts have another one beside them. So there it has to be the same city and event.
 */
export function findEvening(found: Found, stored: StoredShow[]): number | null {
  const artist = fold(found.artist);
  const alikeIn = (i: number, withVenue: boolean) => {
    const { cityNames, venue, eventName, lineup } = stored[i];
    const known = new Set([...found.cityNames, ...cityNames, artist, ...lineup].flatMap(split));
    const theirs = withVenue ? [eventName, venue] : [eventName];
    const ours = withVenue ? [found.eventName, found.venue] : [found.eventName];
    const alike = Math.max(...ours.flatMap((a) => theirs.map((b) => shared(a, b, known))));
    // Half a tour may be on the bill of the festival it stops at
    const others = oneEvening(stored[i]) ? lineup.filter((name) => !names(artist, name)) : [];
    return alike + (names(eventName, artist) && !lineup.some((name) => names(name, artist)) ? 1 : 0)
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
  const mayLack = (i: number) => !stored[i].wholeBill || !oneEvening(stored[i]);
  const inCity = (i: number) => (stored[i].cityId === found.cityId ? alikeIn(i, mayLack(i)) : 0);
  if (thatDay.some((i) => inCity(i) > 0)) return best(thatDay, inCity);
  // Download is in Donington for one site and in Derby for the other
  return best(thatDay.filter((i) => mayLack(i) && near(stored[i], found)), (i) => alikeIn(i, false));
}
