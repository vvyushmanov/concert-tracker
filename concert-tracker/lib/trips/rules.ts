/**
 * How a trip around a concert is put together (#216): which concerts can follow each other, the
 * best ones for given days, and a short, a one-week and a two-week version. docs/TRIPS.md has the
 * rules in words. Days are midnight UTC, like a concert's (lib/concertDates.ts). Pure functions,
 * for server and browser.
 */
import type { Rates } from '@/lib/currencies';
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import type { Price } from '@/lib/concertRow';
import { isSaved, type ConcertStatus } from '@/lib/concertStatus';
import { rideEuros, rideHours, type City } from './rides';
import { atLeast, SURE, visasOf, type Entry, type State, type Visa } from './visas';

/** From home to a concert's city, one way. The way back is the same. */
export interface Way {
  by: 'air' | 'land';
  /** The longer of there and back, waits included. */
  hours: number;
  /** There. */
  hoursOut: number;
  /** Half a return fare, or a guess. */
  euros: number;
  /** fare: seen on sale for this city; guess: worked out from the distance. */
  basis: 'fare' | 'guess';
  /** Airports; null by land, or where none is near. */
  from: string | null;
  to: string | null;
  /** The country one lands in: the airport of a city near a border may be on the other side of it. Null like `to`. */
  lands: string | null;
  /** From that airport to the city. */
  airportKm: number;
  /** From each airport near the city, by its code: a flight may be chosen to another one. */
  kmFrom?: Record<string, number>;
  /** The days that fare was for. */
  fareDays: TripDays | null;
  /** How many hours earlier evening comes there than at home; less than 0 to the west. */
  ahead: number;
}

/** An artist on the bill whom the user follows. */
export interface Act {
  id: number;
  favorite: boolean;
  plays: number;
}

export interface TripConcert {
  id: number;
  /** "Ashen Meridian · Vow of Salt". */
  who: string;
  /** The festival's or the tour's name, if it says more than `who`. */
  what: string | null;
  day: number;
  /** Its last day: a festival has several. */
  last: number;
  city: City;
  venue: string;
  status: ConcertStatus;
  delisted: boolean;
  acts: Act[];
  ticket: Price | null;
  way: Way;
}

/** The user's own, in the settings. */
export interface TripLimits {
  /** The longest ride by train or bus. */
  rideHours: number;
  /** The longest trip, the days of both flights included. */
  maxDays: number;
  /** What they usually pay for a night. */
  nightEuros: number;
}
export const DEFAULT_LIMITS: TripLimits = { rideHours: 6, maxDays: 16, nightEuros: 70 };
export const RIDE_OPTIONS = [2, 3, 4, 5, 6, 8, 10] as const;
/** Weekend to weekend: one week, or two. */
export const DAYS_OPTIONS = [9, 16] as const;
export const MAX_NIGHT_EUROS = 1000;

/** Limits as sent by the browser or stored; null when they are none. */
export function parseLimits(v: unknown): TripLimits | null {
  if (!v || typeof v !== 'object') return null;
  const { rideHours, maxDays, nightEuros } = v as Record<keyof TripLimits, unknown>;
  if (!(RIDE_OPTIONS as readonly unknown[]).includes(rideHours) || !(DAYS_OPTIONS as readonly unknown[]).includes(maxDays)) return null;
  if (!Number.isInteger(nightEuros) || (nightEuros as number) < 0 || (nightEuros as number) > MAX_NIGHT_EUROS) return null;
  return { rideHours, maxDays, nightEuros } as TripLimits;
}

/** A concert the user is going to, wherever it is. */
export interface Going {
  id: number;
  who: string;
  city: string;
  day: number;
  last: number;
  /** An evening out from home: one can be back for it on the last day of a trip. */
  atHome: boolean;
}

export interface TripRules extends TripLimits {
  /** "Closer to home" (lib/distance.ts): a longer flight isn't worth a few days. */
  nearHours: number;
  /** The first day one can leave is the next. */
  today: number;
  going: Going[];
  /** What it takes to get into each country (visas.ts); null: the user hasn't said which passport they have. */
  visas: Record<string, Entry> | null;
  /** The worst that a country may take for the app to plan a trip there by itself. Without: SURE. */
  least?: State;
  /** What a euro is in other currencies (#391). */
  rates?: Rates;
}

export interface TripDays {
  /** The day one leaves home, and the day one is back. */
  out: number;
  back: number;
}
export interface Plan extends TripDays {
  /** By day. */
  picks: TripConcert[];
}
export interface ScoredPlan extends Plan {
  /** What the concerts are worth, less a part of what the trip costs: to compare plans, 0 means nothing. */
  score: number;
}

/** Before work, on a day whose evening before had a concert, or after work on the day one leaves. */
const SHORT_RIDE_HOURS = 2;
/** Leaving in the morning of a free day, one is there for the evening. */
const SAME_DAY_HOURS = 5;
/** On a work day one leaves this much later. */
const AFTER_WORK = 10;

const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);

/** 0 is Sunday. */
export const weekday = (day: number): number => (day / DAY + 4) % 7;
export const isWeekend = (day: number): boolean => weekday(day) === 0 || weekday(day) === 6;
export const dayCount = ({ out, back }: TripDays): number => (back - out) / DAY + 1;
/** Other days for a plan: not in the past, a night at least, and no longer than the user's limit; a trip that is longer already may get shorter, one that has begun may end earlier or later. */
export const canBe = (next: TripDays, now: TripDays, rules: Pick<TripRules, 'today' | 'maxDays'>): boolean =>
  (next.out > rules.today || next.out === now.out) && next.back > Math.max(next.out, rules.today) && (dayCount(next) <= rules.maxDays || dayCount(next) < dayCount(now));
export const byDay = (list: TripConcert[]): TripConcert[] => [...list].sort((a, b) => a.day - b.day || a.last - b.last || a.id - b.id);

/** Also when one ends on the day the other begins. */
export const overlap = (a: TripDays, b: TripDays): boolean => a.out <= b.back && b.out <= a.back;

/** Those of them a trip on these days holds: of two on the same evening the earlier one. */
export function heldBy(days: TripDays, list: TripConcert[]): TripConcert[] {
  const picks: TripConcert[] = [];
  for (const c of byDay(list)) if (c.day >= days.out && c.last <= days.back && !picks.some((p) => c.day <= p.last)) picks.push(c);
  return picks;
}

/** Every day it is on. */
export const daysOf = (c: Pick<TripConcert, 'day' | 'last'>): number[] => range(0, (c.last - c.day) / DAY).map((n) => c.day + n * DAY);

/** A train that takes little longer than an estimate may is still one for the early morning. */
const TIMED_EXTRA_HOURS = 0.5;
export const EARLY_RIDE_HOURS = SHORT_RIDE_HOURS + TIMED_EXTRA_HOURS;

/** Why one can't see `b` after `a`, or ''. `timed`: how long the ride takes by the timetable, instead of the estimate. */
export function clash(a: TripConcert, b: TripConcert, rules: Pick<TripRules, 'rideHours'>, timed?: number): string {
  if (b.day <= a.last) return 'the same evening';
  const hours = timed ?? rideHours(a.city, b.city);
  if (hours === Infinity) return `no train or bus between ${a.city.name} and ${b.city.name}`;
  const between = () => `${timed === undefined ? '~' : ''}${Number(hours.toFixed(1))} h from ${a.city.name} to ${b.city.name}`;
  if (hours > rules.rideHours) return `${between()}, over your ${rules.rideHours} h`;
  // A free day in between, or a weekend, has time for any ride.
  if (hours <= (timed === undefined ? SHORT_RIDE_HOURS : EARLY_RIDE_HOURS) || isWeekend(b.day) || b.day - a.last > DAY) return '';
  return `${between()} on a work day`;
}

/** From the airport to the city. */
export const GROUND_KM_PER_HOUR = 80;
/** To the city itself, not to its airport. */
const doorHours = (w: Way, hours = w.hours): number => hours + w.airportKm / GROUND_KM_PER_HOUR;

/** The first evening one has there, leaving home on this day: the next one, unless the way is very short or very long. */
function firstEvening(way: Way, out: number): number {
  const hours = doorHours(way, way.hoursOut);
  if (isWeekend(out) ? hours <= SAME_DAY_HOURS : way.by === 'land' && hours <= SHORT_RIDE_HOURS) return out;
  const late = hours + way.ahead + (isWeekend(out) ? 0 : AFTER_WORK) - SAME_DAY_HOURS;
  return out + Math.max(1, Math.ceil(late / 24)) * DAY;
}
/** Is one there for its first evening, leaving home on this day? */
const inTime = (c: TripConcert, out: number): boolean => c.day >= firstEvening(c.way, out);
/** Leaving tomorrow, is one too late for one of these? */
export const tooLate = (must: TripConcert[], { today }: Pick<TripRules, 'today'>): boolean => must.some((c) => !inTime(c, today + DAY));
/** Can one be there from its first day to its last, between these two flights? */
export const fitsDays = (c: TripConcert, { out, back }: TripDays): boolean => inTime(c, out) && c.last < back;

/** What is wrong with the way there and the way back: a plan stays as it was made, also when a flight or a concert moved since. */
export function wayProblems({ out, back, picks }: Plan): { there: string; back: string } {
  const [first, last] = [picks[0], picks[picks.length - 1]];
  return {
    there: first && !inTime(first, out) ? 'Too late for the first concert' : '',
    back: last && last.last >= back ? 'The last concert is that evening' : '',
  };
}

/**
 * The ways of a plan. Two concerts in one city may have been seen at two prices: then one return
 * fare counts for both ways, the one for the nearest days.
 */
export function waysOf({ out, back, picks }: Plan): { there: Way; back: Way } | null {
  if (picks.length === 0) return null;
  const [first, last] = [picks[0], picks[picks.length - 1]];
  if (first.city.key !== last.city.key) return { there: first.way, back: last.way };
  const off = (d: TripDays) => Math.abs(d.out - out) + Math.abs(d.back - back);
  const fares = picks.filter((c) => c.city.key === first.city.key && c.way.fareDays).map((c) => c.way);
  const way = fares.sort((a, b) => off(a.fareDays!) - off(b.fareDays!))[0] ?? first.way;
  return { there: way, back: way };
}

/** What the user is going to on these days, but not on this trip. */
export const missed = ({ out, back, picks }: Plan, going: Going[]): Going[] =>
  going.filter((g) => g.last >= out && (g.atHome ? g.day < back : g.day <= back) && !picks.some((c) => c.id === g.id));

/**
 * How much a concert is worth, in the same units as euros. By the artists not seen yet on this
 * trip: a tour's next date is worth nothing, unless the user marked it.
 */
export function worth(c: TripConcert, seen?: ReadonlySet<number>): number {
  const fresh = seen ? c.acts.filter((a) => !seen.has(a.id)) : c.acts;
  if (c.acts.length > 0 && fresh.length === 0 && !isSaved(c.status)) return 0;
  const mark = c.status === 'GOING' ? 150 : c.status === 'INTERESTED' ? 25 : 0;
  // The best one counts in full, the second half, the third a third: a festival is worth more than a club show, not ten times more
  const acts = fresh.map((a) => (a.favorite ? 50 : 0) + Math.min(50, 14 * Math.log10(1 + a.plays))).sort((a, b) => b - a);
  return 40 + acts.reduce((sum, v, i) => sum + v / (i + 1), 0) + mark;
}

const EURO_PER_HOUR = 15;
/** How much of a cost counts against what the concerts are worth. */
const TRAVEL_WEIGHT = 0.6;
const HOUSING_WEIGHT = 0.2;
/** A trip over the days of a concert the user is going to. */
const MISSED = 150;
/** On a work day one leaves after work, but the way back takes a part of it. */
const LEAVE_ON_WORKDAY = 10;
const RETURN_ON_WORKDAY = 20;

/** What days off work count, for one who leaves or is back on a work day. */
export const workdays = (d: TripDays): number => (isWeekend(d.out) ? 0 : LEAVE_ON_WORKDAY) + (isWeekend(d.back) ? 0 : RETURN_ON_WORKDAY);

/** As the page shows it, like isNear() (lib/distance.ts). */
const shownHours = (hours: number): number => Number(hours.toFixed(1));
/** Is it near enough for a trip of a few days? */
export const forShort = (w: Way, { nearHours }: Pick<TripRules, 'nearHours'>): boolean => shownHours(w.hours) <= nearHours;

type VisaRules = Pick<TripRules, 'visas' | 'today'>;
/** What the trip takes at the borders, the worst first: for its cities, and for the airports of its first and last one. */
export const visasFor = ({ picks, ...days }: Plan, { visas, today }: VisaRules): Visa[] =>
  visasOf(visas, [...picks.map((c) => c.city.country), ...[picks[0], picks[picks.length - 1]].flatMap((c) => c?.way.lands ?? [])], days, today);
/** The countries of these concerts that one gets into on such a trip. Those of a must are among them whatever they take: that is for the user to decide. */
function openCountries(concerts: TripConcert[], { visas, today, least = SURE }: TripRules, days: TripDays, must: TripConcert[]): ReadonlySet<string> {
  const countries = new Set(concerts.map((c) => c.city.country));
  if (!visas) return countries;
  const areas = new Set(must.map((c) => visas[c.city.country]?.area));
  return new Set(Array.from(countries).filter((code) => areas.has(visas[code]?.area) || visasOf(visas, [code], days, today).every((v) => atLeast(v.state, least))));
}

const wayCost = (w: Way): number => w.euros + EURO_PER_HOUR * doorHours(w);

interface Chain {
  value: number;
  concert: TripConcert;
  before: Chain | null;
  /** The artists of all of it: seenOf(). Few chains are ever asked. */
  seen?: ReadonlySet<number>;
}
const seenOf = (chain: Chain): ReadonlySet<number> =>
  (chain.seen ??= new Set([...(chain.before ? Array.from(seenOf(chain.before)) : []), ...chain.concert.acts.map((a) => a.id)]));
/** What a concert is worth depends on the ones before it, so the best chain so far may not stay the best: a few are kept. */
const CHAINS = 100;

/** The best concerts for these days, all of `must` among them; null when that can't be done. `atEnds`: may it be the first or the last one, with the way there or back? */
export function solve(concerts: TripConcert[], rules: TripRules, days: TripDays, must: TripConcert[] = [], atEnds: (c: TripConcert) => boolean = () => true): ScoredPlan | null {
  if (days.out <= rules.today || days.back <= days.out || must.some((c) => !fitsDays(c, days))) return null;
  const needed = new Set(must.map((c) => c.id));
  const fit = concerts.filter((c) => fitsDays(c, days) && (!c.delisted || needed.has(c.id)));
  const isOpen = openCountries(fit, rules, days, must);
  const list = byDay(fit.filter((c) => isOpen.has(c.city.country)));
  /** The chains that end with each concert, the best first. None leaves out a must: one that was passed is lost. */
  const ends: Chain[][] = [];
  let lastMust = -1;
  list.forEach((concert, i) => {
    const full = worth(concert);
    const found: Chain[] = [];
    if (lastMust === -1 && atEnds(concert)) found.push({ value: full - TRAVEL_WEIGHT * wayCost(concert.way), concert, before: null });
    for (let j = Math.max(0, lastMust); j < i; j++) {
      if (ends[j].length === 0 || clash(list[j], concert, rules)) continue;
      const ride = TRAVEL_WEIGHT * (rideEuros(list[j].city, concert.city) + EURO_PER_HOUR * rideHours(list[j].city, concert.city));
      for (const before of ends[j]) {
        const least = found.length < CHAINS ? -Infinity : found[found.length - 1].value;
        if (before.value + full - ride <= least) break; // nor do the ones after it
        const seen = seenOf(before);
        const own = concert.acts.some((a) => seen.has(a.id)) ? worth(concert, seen) : full;
        const value = before.value + own - ride;
        if ((own <= 0 && !needed.has(concert.id)) || value <= least) continue;
        let at = found.length;
        while (at > 0 && found[at - 1].value < value) at--;
        found.splice(at, 0, { value, concert, before });
        if (found.length > CHAINS) found.pop();
      }
    }
    ends.push(found);
    if (needed.has(concert.id)) lastMust = i;
  });

  let best: { chain: Chain; value: number } | null = null;
  for (const [chain] of ends.slice(Math.max(0, lastMust))) {
    if (!chain || !atEnds(chain.concert)) continue;
    const value = chain.value - TRAVEL_WEIGHT * wayCost(chain.concert.way);
    if (!best || value > best.value) best = { chain, value };
  }
  if (!best) return null;
  const picks: TripConcert[] = [];
  for (let c: Chain | null = best.chain; c; c = c.before) picks.unshift(c.concert);
  const plan = { ...days, picks };
  return { ...plan, score: best.value - (dayCount(days) - 1) * rules.nightEuros * HOUSING_WEIGHT - missed(plan, rules.going).length * MISSED };
}

export const LENGTHS = ['short', 'week', 'two'] as const;
export type Length = (typeof LENGTHS)[number];
export const LENGTH_NAME: Record<Length, string> = { short: 'Short', week: 'One week', two: 'Two weeks' };

export type Version = { length: Length; plan: Plan; no?: undefined } | { length: Length; plan: null; no: string };

const WEEK_DAYS = 9;
export const TWO_WEEKS_DAYS = 16;

/** One of the versions around the concerts one must see; or why there is no such trip. */
export function versionOf(length: Length, concerts: TripConcert[], rules: TripRules, must: TripConcert[]): Version {
  const first = Math.min(...must.map((c) => c.day));
  const last = Math.max(...must.map((c) => c.last));
  const span = (last - first) / DAY + 1;
  // A few days are for a short way there and back, in between one goes by train. Another concert in a must's city is as near as that
  const atEnds = (c: TripConcert) => length !== 'short' || forShort(c.way, rules) || must.some((m) => m.city.key === c.city.key);
  const best = (list: [out: number, days: number][], cost: (d: TripDays) => number = () => 0): Plan | null => {
    let top: ScoredPlan | null = null;
    for (const [out, days] of list) {
      const plan = days <= rules.maxDays ? solve(concerts, rules, { out, back: out + (days - 1) * DAY }, must, atEnds) : null;
      if (plan && (!top || plan.score - cost(plan) > top.score)) top = { ...plan, score: plan.score - cost(plan) };
    }
    return top && { out: top.out, back: top.back, picks: top.picks };
  };
  // Two that can't follow each other may still have one in between that helps, but not two on one evening.
  const pairs = byDay(must).slice(1).map((b, i) => ({ a: byDay(must)[i], b }));
  const apart = pairs.find(({ a, b }) => clash(a, b, rules));
  const never = pairs.some(({ a, b }) => b.day <= a.last);
  const answer = (plan: Plan | null, no: string): Version =>
    plan ? { length, plan } : { length, plan: null, no: tooLate(must, rules) ? 'There is not enough time left before the concert' : no };
  const unfit = (days: string) =>
    apart ? `${apart.a.who} and ${apart.b.who} don’t go together: ${clash(apart.a, apart.b, rules)}` : `${must.length > 1 ? 'Your must-see concerts don’t' : 'The concert doesn’t'} fit into ${days}`;

  if (length === 'short') {
    const far = must.filter((c) => !forShort(c.way, rules)).map((c) => shownHours(c.way.hours));
    if (far.length > 0) return answer(null, `The way there takes ${Math.max(...far)} h, over your ${rules.nearHours} h for a short trip`);
    // Three or four days; one more for a festival that takes three itself.
    const nights = span > 2 ? [span + 1] : [2, 3];
    // Of two that are as good, the one that arrives the evening before
    return answer(span > 3 || never ? null : best([1, 0, 2].flatMap((n) => nights.map((k): [number, number] => [first - n * DAY, k + 1])), workdays), unfit('a few days'));
  }

  const days = length === 'week' ? WEEK_DAYS : TWO_WEEKS_DAYS;
  if (days > rules.maxDays) return answer(null, `Longer than your ${rules.maxDays} days`);
  // From weekend to weekend. Where no such days hold the concerts, a festival that ends on a Sunday say, any others about as long.
  const saturday = first - ((weekday(first) + 1) % 7) * DAY;
  const weekends = range(0, Math.ceil(days / 7)).map((n): [number, number] => [saturday - n * 7 * DAY, days]);
  const others = range(0, days).flatMap((n) => [days - 1, days, days + 1].map((k): [number, number] => [first - n * DAY, k]));
  return answer(never ? null : best(weekends) ?? best(others, workdays), unfit(length === 'week' ? 'one week' : 'two weeks'));
}

/** All three, for the user to choose from. */
export const versions = (concerts: TripConcert[], rules: TripRules, must: TripConcert[]): Version[] => LENGTHS.map((l) => versionOf(l, concerts, rules, must));

/** The one to start with: the short one, unless a week has more concerts; else what there is. */
export function firstVersion(of: (length: Length) => Version): (Version & { plan: Plan }) | null {
  const isMade = (v: Version): v is Version & { plan: Plan } => v.plan !== null;
  const [short, week] = [of('short'), of('week')];
  if (isMade(week) && !(isMade(short) && short.plan.picks.length >= week.plan.picks.length)) return week;
  const v = isMade(short) ? short : of('two');
  return isMade(v) ? v : null;
}

export interface Swap {
  concert: TripConcert;
  /** What it takes to get there, when the trip has nothing like it yet and it isn't easy. */
  visa?: Visa;
  /** The picks with it. */
  picks: TripConcert[];
  /** What has to go for it, and why. */
  gone: TripConcert[];
  why: string;
}

/** The picks with one more concert, without those it can't go with. */
export function swapIn(concert: TripConcert, picks: TripConcert[], rules: Pick<TripRules, 'rideHours'>): Swap {
  let list = byDay([...picks, concert]);
  const gone: TripConcert[] = [];
  let why = '';
  for (;;) {
    const at = list.indexOf(concert);
    const bad = [list[at - 1], list[at + 1]].find((c, i) => c && (i === 0 ? clash(c, concert, rules) : clash(concert, c, rules)));
    if (!bad) return { concert, picks: list, gone, why };
    why ||= bad.day < concert.day ? clash(bad, concert, rules) : clash(concert, bad, rules);
    gone.push(bad);
    list = list.filter((c) => c !== bad);
  }
}

/** The other concerts of these days one could see from a city of the trip, the best first, and last those one can't get to. Without the countries the user won't go to. */
export function otherConcerts(concerts: TripConcert[], plan: Plan, rules: TripRules): Swap[] {
  const ids = new Set(plan.picks.map((c) => c.id));
  const seen = new Set(plan.picks.flatMap((c) => c.acts.map((a) => a.id)));
  const areas = new Set(visasFor(plan, rules).map((v) => v.entry.area));
  const visaFor = (c: TripConcert): Visa | undefined => visasOf(rules.visas, [c.city.country], plan, rules.today).find((v) => !areas.has(v.entry.area) && !atLeast(v.state, 'arrival'));
  const shut = (v?: Visa) => Number(v !== undefined && !atLeast(v.state, SURE));
  return concerts
    .filter((c) => !ids.has(c.id) && !c.delisted && fitsDays(c, plan))
    .filter((c) => plan.picks.length === 0 || plan.picks.some((p) => rideHours(p.city, c.city) <= rules.rideHours))
    .map((concert) => ({ concert, visa: visaFor(concert) }))
    .filter(({ visa }) => visa?.state !== 'no')
    .sort(({ concert: a, visa: v }, { concert: b, visa: w }) => shut(v) - shut(w) || worth(b, seen) - worth(a, seen) || worth(b) - worth(a) || a.id - b.id)
    .map(({ concert, visa }) => ({ ...swapIn(concert, plan.picks, rules), visa }));
}

/** The plan on other days: without the concerts that no longer fit. One that didn't fit before (wayProblems) goes only when its end of the trip gets worse. */
export const moveDays = (plan: Plan, days: TripDays): Plan => ({
  ...days,
  picks: plan.picks.filter((c) => (inTime(c, days.out) || days.out <= plan.out) && (c.last < days.back || days.back >= plan.back)),
});

export interface Ride {
  from: City;
  to: City;
  /** The concerts it is between. */
  after: TripConcert;
  before: TripConcert;
  hours: number;
  euros: number;
  day: number;
  when: 'during the day' | 'after work' | 'early, before work';
  /** Before that day's concert; false: in the evening of a day without one. */
  first: boolean;
  /** Over a limit: only when the user made the plan so. */
  problem: string;
}

/** The rides between the cities, each with its day. */
export function ridesOf(picks: TripConcert[], rules: Pick<TripRules, 'rideHours'>): Ride[] {
  return picks.slice(1).flatMap((b, i): Ride[] => {
    const a = picks[i];
    const hours = rideHours(a.city, b.city);
    if (hours === 0) return [];
    const base = { from: a.city, to: b.city, after: a, before: b, hours, euros: rideEuros(a.city, b.city), problem: clash(a, b, rules) };
    if (isWeekend(b.day)) return [{ ...base, day: b.day, when: 'during the day', first: true }];
    if (b.day - a.last <= DAY) return [{ ...base, day: b.day, when: 'early, before work', first: true }];
    return [{ ...base, day: b.day - DAY, when: isWeekend(b.day - DAY) ? 'during the day' : 'after work', first: false }];
  });
}
