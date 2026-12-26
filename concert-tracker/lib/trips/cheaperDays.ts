/**
 * Days near those of a trip on which its flights cost less (#392). Compared are the lowest prices of single tickets
 * of each day, so the ways there and back can be moved each by itself. Pure functions, for server and browser.
 */
import { concertDayKey, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { euros } from '@/lib/flights/view';
import { costsOf } from './costs';
import { canBe, dayCount, isWeekend, missed, moveDays, wayProblems, waysOf, type Plan, type TripDays, type TripRules } from './rules';
import { looseStays, staysOf, type PaidStay } from './stays';
import { chosenFor, waysThere, type Ticket } from './tickets';
import { dayText, listed, plural } from './view';

/** So many days earlier or later. */
export const AROUND = 3;
/** Less than this isn't worth other days: in euros, and of what the flights cost. */
const WORTH_EUROS = 25;
const WORTH_PART = 0.15;
/** Both ways on other days has to save so much more than one of them. */
const BOTH_EUROS = 20;

/** Euros, by day: "2027-02-06". */
export type DayPrices = Record<string, number>;
/** A flight whose day may change, between airports. */
export interface OpenFlight {
  from: string;
  to: string;
  /** Midnight UTC. */
  day: number;
}
type Ends<T> = { there: T | null; back: T | null };
type Rules = TripRules & { tickets: Ticket[]; stays: PaidStay[] };

/** The flights there and back; null: it is by land, over, or chosen already. */
export function openFlights(plan: Plan, rules: Pick<Rules, 'today' | 'rideHours' | 'tickets'>): Ends<OpenFlight> {
  const [ways, ends] = [waysOf(plan), waysThere(plan)];
  if (!ways || !ends) return { there: null, back: null };
  const { of } = chosenFor(plan, rules, rules.tickets);
  const { there, back } = ways;
  const isOpen = (end: 'there' | 'back') => ways[end].by === 'air' && ends[end].day > rules.today && !of(ends[end]);
  return {
    there: isOpen('there') && there.from && there.to ? { from: there.from, to: there.to, day: plan.out } : null,
    back: isOpen('back') && back.from && back.to ? { from: back.to, to: back.from, day: plan.back } : null,
  };
}

export interface CheaperDays {
  days: TripDays;
  /** Euros: what the flights cost less, without what more nights cost. Fewer nights don't count: that is no cheaper flight. */
  saved: number;
  /** What each of them costs more; less than 0: less. */
  flights: number;
  housing: number;
  nights: number;
  /** Days one would fly on now, and has to work. */
  workdays: number[];
}

/** Is there a price for the day as it is, and for another one, of any of these flights? Without that nobody knows whether other days are cheaper. */
export const canCompare = (flights: Ends<OpenFlight>, prices: Ends<DayPrices>): boolean => (['there', 'back'] as const).some((end) => {
  const [flight, list] = [flights[end], prices[end]];
  const has = (n: number) => flight && list?.[concertDayKey(flight.day + n * DAY)] !== undefined;
  return has(0) && Array.from({ length: AROUND }, (_, i) => i + 1).some((n) => has(n) || has(-n));
});

/**
 * Other days that are cheaper by enough: for the way there, the way back, and both, the best one each, the cheapest
 * first. Only days with which all stays as it is: the concerts, what is chosen for the ways, what was entered for housing.
 */
export function cheaperDays(plan: Plan, prices: Ends<DayPrices>, rules: Rules): CheaperDays[] {
  const price = (end: 'there' | 'back', day: number): number | undefined => prices[end]?.[concertDayKey(day)];
  const daysOf = (end: 'there' | 'back', day: number): number[] =>
    price(end, day) === undefined ? [day] : Array.from({ length: 2 * AROUND + 1 }, (_, i) => day + (i - AROUND) * DAY).filter((d) => price(end, d) !== undefined);
  const costOf = ({ out, back }: TripDays) => (price('there', out) ?? 0) + (price('back', back) ?? 0);
  const [now, housing, going] = [costOf(plan), costsOf(plan, rules).housing, missed(plan, rules.going).map((g) => g.id)];
  const enough = Math.max(WORTH_EUROS, WORTH_PART * now);
  const looseWith = (p: Plan) => [...chosenFor(p, rules, rules.tickets).loose, ...looseStays(staysOf(p, rules), rules.stays)];
  const loose = looseWith(plan);
  const routes = (p: Plan) => { const { there, back } = openFlights(p, rules); return [there, back].map((f) => f && `${f.from}-${f.to}`).join(); };

  const fits = (next: Plan): boolean => {
    const [isOut, isBack] = [next.out !== plan.out, next.back !== plan.back];
    if (next.picks.length < plan.picks.length || !canBe(next, plan, rules)) return false;
    // Nobody knows the hour of the cheap flight: not on the day of the first concert
    if (isOut && (next.out >= plan.picks[0].day || wayProblems(next).there)) return false;
    if (isBack && wayProblems(next).back) return false;
    // The prices are of these flights: with other days a ticket may be for one of them, or another airport be better
    if (routes(next) !== routes(plan)) return false;
    return looseWith(next).every((x) => loose.includes(x)) && missed(next, rules.going).every((g) => going.includes(g.id));
  };
  const list = daysOf('there', plan.out).flatMap((out) => daysOf('back', plan.back).flatMap((back): CheaperDays[] => {
    const next = moveDays(plan, { out, back });
    const flights = costOf(next) - now;
    // Each way on another day has to be cheaper by itself
    const isCheaper = (end: 'there' | 'back', to: number, from: number) => to === from || price(end, to)! < price(end, from)!;
    if (!isCheaper('there', out, plan.out) || !isCheaper('back', back, plan.back) || -flights < enough || !fits(next)) return [];
    const more = costsOf(next, rules).housing - housing;
    const workdays = [...(out !== plan.out ? [out] : []), ...(back !== plan.back ? [back] : [])].filter((d) => !isWeekend(d));
    const saved = -flights - Math.max(0, more);
    return saved < enough ? [] : [{ days: { out, back }, saved, flights, housing: more, nights: dayCount(next) - dayCount(plan), workdays }];
  }));

  const moved = ({ days }: CheaperDays) => (Math.abs(days.out - plan.out) + Math.abs(days.back - plan.back)) / DAY;
  const best = (of: (c: CheaperDays) => boolean) => list.filter(of).sort((a, b) => b.saved - a.saved || moved(a) - moved(b))[0];
  const one = [best((c) => c.days.back === plan.back), best((c) => c.days.out === plan.out)].filter((c) => c !== undefined);
  const both = best((c) => c.days.out !== plan.out && c.days.back !== plan.back);
  const isBetter = both && both.saved >= Math.max(0, ...one.map((c) => c.saved)) + BOTH_EUROS;
  return [...one, ...(isBetter ? [both] : [])].sort((a, b) => b.saved - a.saved || moved(a) - moved(b));
}

/** "Leave Thu 4 Feb, return Mon 15 Feb". */
export const daysChanged = ({ out, back }: TripDays, plan: TripDays): string => {
  const parts = [out !== plan.out && `leave ${dayText(out)}`, back !== plan.back && `return ${dayText(back)}`].filter(Boolean).join(', ');
  return parts[0].toUpperCase() + parts.slice(1);
};
/** "The flights cost about €180 less, 2 more nights about €140 more. Thu 4 Feb is a work day." */
export function whatChanges({ flights, housing, nights, workdays }: CheaperDays): string {
  const costs = (n: number) => `about ${euros(Math.round(Math.abs(n)))} ${n < 0 ? 'less' : 'more'}`;
  const count = plural(Math.abs(nights), `${nights > 0 ? 'more' : 'fewer'} night`);
  const parts = [`The flights cost ${costs(flights)}`, nights !== 0 && (Math.round(housing) === 0 ? count : `${count} ${costs(housing)}`)].filter(Boolean);
  return `${parts.join(', ')}.${workdays.length > 0 ? ` ${listed(workdays.map(dayText))} ${workdays.length === 1 ? 'is a work day' : 'are work days'}.` : ''}`;
}
