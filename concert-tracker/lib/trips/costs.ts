/** What a trip costs one person (#216). An estimate, but for the tickets. Pure functions. */
import { dayCount, ridesOf, waysOf, type Plan, type TripConcert, type TripRules } from './rules';
import { daysText } from './view';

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

export function costsOf(plan: Plan, rules: Pick<TripRules, 'rideHours' | 'nightEuros'>): Costs {
  const { picks } = plan;
  const nights = dayCount(plan) - 1;
  const housing = nights * rules.nightEuros;
  const both = waysOf(plan);
  const ways = both ? Math.round(both.there.euros + both.back.euros) : 0;
  const rides = ridesOf(picks, rules).reduce((sum, r) => sum + (r.hours === Infinity ? 0 : r.euros), 0);
  const tickets = Math.round(picks.reduce((sum, c) => sum + (inEuros(c) ?? 0), 0));
  return { ways, rides, nights, housing, tickets, total: ways + rides + housing + tickets, unpriced: picks.filter((c) => inEuros(c) === null) };
}

/** What the price of the flights is based on. */
export function waysBasis(plan: Plan): string {
  const both = waysOf(plan);
  if (!both) return '';
  const { there, back } = both;
  if (there.by === 'land' && back.by === 'land') return 'By train or bus, a guess from the distance.';
  const guesses = [there, back].filter((w) => w.basis === 'guess').length;
  if (guesses === 2) return 'Flights are a guess from the distance: nobody has seen a fare yet.';
  const half = 'Each way counts as half of a return fare seen lately, single tickets may cost more or less.';
  if (guesses === 1) return `${half} One of the two is a guess from the distance.`;
  return there === back && there.fareDays ? `Flights cost what somebody saw lately for ${daysText(there.fareDays)}.` : half;
}
