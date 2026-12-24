/** What a trip costs one person (#216). An estimate, but for the tickets. Pure functions. */
import { euros } from '@/lib/flights/view';
import { byAir, fareNow, type Fare } from './fares';
import { dayCount, ridesOf, waysOf, type Plan, type Swap, type TripConcert, type TripRules } from './rules';
import { dayText, daysText, listed } from './view';

/** `fare`: of a saved trip, the price of its flights as it was looked up. */
type CostRules = Pick<TripRules, 'rideHours' | 'nightEuros' | 'today'> & { fare?: Fare | null };

export interface Costs {
  /** There and back; by land for a city next door. */
  ways: number;
  rides: number;
  nights: number;
  housing: number;
  tickets: number;
  total: number;
  /** Concerts whose ticket isn't in the sum: no price yet, or one in another currency. */
  unpriced: TripConcert[];
}

const inEuros = (c: TripConcert): number | null => (c.ticket?.currency === 'EUR' ? c.ticket.amount : null);

export function costsOf(plan: Plan, rules: CostRules): Costs {
  const { picks } = plan;
  const nights = dayCount(plan) - 1;
  const housing = nights * rules.nightEuros;
  const both = waysOf(plan);
  const fare = fareNow(plan, rules.fare, rules.today);
  const guess = (what: (by: 'air' | 'land') => boolean) => (both ? [both.there, both.back].reduce((sum, w) => sum + (what(w.by) ? w.euros : 0), 0) : 0);
  const ways = Math.round(fare === null ? guess(() => true) : fare + guess((by) => by === 'land'));
  const rides = ridesOf(picks, rules).reduce((sum, r) => sum + (r.hours === Infinity ? 0 : r.euros), 0);
  const tickets = Math.round(picks.reduce((sum, c) => sum + (inEuros(c) ?? 0), 0));
  return { ways, rides, nights, housing, tickets, total: ways + rides + housing + tickets, unpriced: picks.filter((c) => inEuros(c) === null) };
}

/** What another concert would change of the plan: "travel +€40", or whose place it would take. */
export function swapText({ picks, gone, why }: Pick<Swap, 'picks' | 'gone' | 'why'>, plan: Plan, rules: CostRules): string {
  if (gone.length > 0) return `instead of ${listed(gone.map((g) => g.who))}: ${why}`;
  // Without the price of the flights as they are: that of the others isn't known
  const [now, then] = [plan.picks, picks].map((picks) => costsOf({ ...plan, picks }, { ...rules, fare: null }));
  const extra = then.ways + then.rides - now.ways - now.rides;
  return extra === 0 ? 'nothing more to travel' : `travel ${extra > 0 ? '+' : '−'}${euros(Math.abs(extra))}`;
}

/** What the price of the flights is based on. */
export function waysBasis(plan: Plan, { fare, today }: Pick<CostRules, 'fare' | 'today'>): string {
  const both = waysOf(plan);
  if (!both) return '';
  if (fareNow(plan, fare, today) !== null) {
    const { live, prices } = fare!;
    const on = dayText(prices[prices.length - 1].day);
    const air = byAir(plan);
    return `Flights cost what ${live ? 'was on sale' : 'others found'} for these days on ${on}.${air.there && air.back ? '' : ' The way by train or bus is a guess from the distance.'}`;
  }
  const { there, back } = both;
  if (there.by === 'land' && back.by === 'land') return 'By train or bus, a guess from the distance.';
  const guesses = [there, back].filter((w) => w.basis === 'guess').length;
  if (guesses === 2) return 'Flights are a guess from the distance: nobody has seen a fare yet.';
  const half = 'Each way counts as half of a return fare seen lately, single tickets may cost more or less.';
  if (guesses === 1) return `${half} One of the two is a guess from the distance.`;
  return there === back && there.fareDays ? `Flights cost what somebody saw lately for ${daysText(there.fareDays)}.` : half;
}
