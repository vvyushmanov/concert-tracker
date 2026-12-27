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
export const NEARBY_KM = 40;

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

const ARTICLES = 'the le la les l of am im der die das de du des del und and et at in on a an'.split(' ');
/** They say nothing about which one it is. */
const FILLERS = new Set([...ARTICLES, ...('with for from open air fest festival festivals live music musik musique venue '
  + 'tour tournee tourne world europe european uk ireland germany deutschland france winter spring summer autumn fall night nights day days '
  + 'show shows concert concerts konzert presents present special guest guests support headline headliner headlining co farewell final last reunion album release new '
  + 'sold out tickets anniversary years tribute metal rock not listed tba tbd tbc').split(' ')]);
/** Every town has them. They tell two halls of one house apart, but two houses that both have a "sala" aren't one. */
const KINDS = new Set(('o2 02 club klub clubs hall halle hala arena academy theatre theater teatro teatr zenith centre center centro centrum zentrum cultural kulturhaus kulturzentrum culture '
  + 'house haus maison casa sala salle saal room rooms stage bar pub cafe park parc stadium stadion stade garden square place plaza city town village stadt ville north south main small big').split(' '));

const FESTIVAL = new Set(['open', 'air', 'fest', 'festival', 'festivals', 'rock', 'metal', 'days']);

const split = (text: string): string[] => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** The words of a venue or an event, without numbers, and those that are known: of the city, of who plays. */
const wordsOf = (text: string, known: Set<string>, without = FILLERS): Set<string> => new Set(split(text).filter((w) => !/^\d+$/.test(w) && !without.has(w) && !known.has(w)));

const same = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((w) => b.has(w));

/** How many telling words two names share, when one of them has none that the other lacks: "Backstage Werk" is "Backstage", and not "Backstage Halle". */
function shared(a: string, b: string, known: Set<string>): number {
  const [few, many] = [wordsOf(a, known), wordsOf(b, known)].sort((x, y) => x.size - y.size);
  return [...few].every((w) => many.has(w)) ? [...few].filter((w) => w.length > 2 && !KINDS.has(w)).length : 0;
}

/** Two houses of one city: there "The O2" and "Zénith de Paris" are names, too. But a "Rock Club" isn't the "Live Club". */
function sameHouse(a: string, b: string, known: Set<string>): boolean {
  const [ours, theirs] = [a, b].map((text) => wordsOf(text, known, new Set(ARTICLES)));
  return same(ours, theirs) && [...ours].some((w) => !FILLERS.has(w));
}

/** A festival is often called after its town: "Wacken Open Air", "Rock in Rio". The artist's own name says nothing here either. */
function sameFestival(a: string, b: string, artist: Set<string>): boolean {
  const plain = (text: string) => new Set(split(text).filter((w) => !/^\d+$/.test(w) && !artist.has(w)));
  return same(plain(a), plain(b)) && split(a).some((w) => FESTIVAL.has(w)) && [...wordsOf(a, artist)].some((w) => !KINDS.has(w));
}

/** Those with the most: several when they have as many. */
function best(indexes: number[], score: (i: number) => number, atLeast = 1): number[] {
  const by = indexes.map((i) => ({ i, score: score(i) }));
  const most = Math.max(atLeast, ...by.map((b) => b.score));
  return by.filter((b) => b.score === most).map((b) => b.i);
}

export const isNear = (a: Place, b: Place): boolean => a.at !== null && b.at !== null && distanceKm(a.at, b.at) <= NEARBY_KM;

const oneEvening = (show: Evening): boolean => show.start === show.end;

/** Is this name in the text, as whole words? "Iron" is in "Iron Fog", too: where that is somebody else, ask about both. */
const names = (text: string, name: string): boolean => name.length > 3 && ` ${split(text).join(' ')} `.includes(` ${split(name).join(' ')} `);

/**
 * The stored shows that this may be, by their indexes: none, one, or several that nothing tells apart.
 *
 * An artist plays once a day in a country, so on one evening the country is enough: in the stored concerts
 * 23 of 20,050 have two, and there the place decides. Not so on the days of a festival: a band plays one on
 * Saturday and a club at the other end of the country on Friday. There the place has to be near, or the name
 * alike: Rock am Ring is in Nürburg for one site and in Andernach for the other. The artist's own name says
 * nothing there: every show of theirs has it.
 *
 * Where the artist isn't on the bill, it is the show of the same day in the same city that is called alike, or
 * whose event is, near by: two bands of one evening may each be known from an answer of its own. The house
 * counts only there. A listing would have named the artist, and in one house there are often two shows at once:
 * 176 of 7,177 stored concerts have another one beside them. So there it has to be the event, and the next town
 * counts only for a festival, whose bill grows until the last week.
 *
 * `countryIsEnough`: false where the place has to say so on one evening, too.
 */
export function mayBe(found: Found, stored: StoredShow[], countryIsEnough = true): number[] {
  const artist = fold(found.artist);
  /** By the names of the events alone; also by an event that the answer takes for the house, as it does at festivals; or by the houses, too. */
  const alikeBy = (by: 'event' | 'festival' | 'house') => (i: number) => {
    const { cityNames, venue, eventName, lineup } = stored[i];
    const known = new Set([...found.cityNames, ...cityNames, artist, ...lineup].flatMap(split));
    const own = new Set(split(artist));
    const alike = (a: string, b: string) => shared(a, b, known) || (sameFestival(a, b, own) ? 1 : 0);
    // Half a tour may be on the bill of the festival it stops at
    const others = oneEvening(stored[i]) ? lineup.filter((name) => !names(artist, name)) : [];
    const house = () => alike(found.venue, venue) || (stored[i].cityId === found.cityId && sameHouse(found.venue, venue, known) ? 1 : 0);
    return alike(found.eventName, eventName)
      + Math.max(by !== 'event' ? alike(found.venue, eventName) : 0, ...(by === 'house' ? [alike(found.eventName, venue), house()] : []))
      + (names(eventName, artist) && !lineup.some((name) => names(name, artist)) ? 1 : 0)
      + others.filter((name) => names(found.eventName, name)).length;
  };
  const alike = alikeBy('house');
  const thatDay = stored.flatMap((s, i) => (s.countryId === found.countryId && s.start <= found.end && s.end >= found.start ? [i] : []));

  const theirs = thatDay.filter((i) => stored[i].lineup.includes(artist));
  for (const theSame of [
    (i: number) => stored[i].cityId === found.cityId,
    (i: number) => isNear(stored[i], found),
    (i: number) => alike(i) > 0,
  ]) {
    const those = theirs.filter(theSame);
    if (those.length > 0) return best(those, alike, 0);
  }
  const thatEvening = countryIsEnough && oneEvening(found) ? theirs.filter((i) => oneEvening(stored[i])) : [];
  if (thatEvening.length > 0) return thatEvening.length === 1 ? thatEvening : []; // two, and neither is near
  const inCity = (i: number) => (stored[i].cityId !== found.cityId ? 0 : alikeBy(!stored[i].wholeBill ? 'house' : oneEvening(stored[i]) ? 'event' : 'festival')(i));
  if (thatDay.some((i) => inCity(i) > 0)) return best(thatDay, inCity);
  // Download is in Donington for one site and in Derby for the other
  return best(thatDay.filter((i) => isNear(stored[i], found) && !(stored[i].wholeBill && oneEvening(stored[i]))), alikeBy('event'));
}

/**
 * The index of the stored show, or null: it is another one, or nobody can tell which. Two evenings in one hall are one
 * line on a band's page ("12 and 13 January") and two listings: it is the first of them.
 */
export function findEvening(found: Found, stored: StoredShow[]): number | null {
  const those = mayBe(found, stored);
  if (those.length < 2) return those[0] ?? null;
  const days = new Set(those.map((i) => stored[i].start));
  const oneEach = !oneEvening(found) && days.size === those.length && those.every((i) => oneEvening(stored[i]) && stored[i].lineup.includes(fold(found.artist)));
  return oneEach ? those.find((i) => stored[i].start === Math.min(...days))! : null;
}
