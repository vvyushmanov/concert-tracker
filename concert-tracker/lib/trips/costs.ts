/** What a trip costs one person (#216), in euros. An estimate, but for the tickets and what the user paid. Pure functions. */
import { toEuros, type Money } from '@/lib/currencies';
import { euros } from '@/lib/flights/view';
import { byAir, fareNow, type Fare } from './fares';
import { looseStays, nightsOf, paidFor, staysOf, type PaidStay } from './stays';
import { chosenFor, priceOf, ticketEuros, waysThere, type Ticket } from './tickets';
import { dayCount, ridesOf, waysOf, type Plan, type Swap, type TripConcert, type TripRules } from './rules';
import { dayText, daysText, listed } from './view';

/** `fare`: of a saved trip, the price of its flights as it was looked up. `tickets`: what the user chose. `stays`: what they paid for housing. */
type CostRules = Pick<TripRules, 'rideHours' | 'nightEuros' | 'today' | 'rates'> & { fare?: Fare | null; tickets?: Ticket[]; stays?: PaidStay[] };

export interface Costs {
  /** There and back; by land for a city next door. */
  ways: number;
  rides: number;
  nights: number;
  housing: number;
  tickets: number;
  total: number;
  /** Concerts whose ticket isn't in the sum: no price yet, or no rate for its currency. */
  unpriced: TripConcert[];
  /** What the user paid in a currency there is no rate for: the sum has the estimate instead. */
  unrated: Money[];
  /** What the user paid for ways and nights this plan doesn't have: not in the sum. */
  loose: Money[];
  /** Is there a price of another currency in the sum? */
  converted: boolean;
}

export function costsOf(plan: Plan, rules: CostRules): Costs {
  const { picks } = plan;
  const stays = staysOf(plan, rules).map((s) => ({ nights: nightsOf(s), price: paidFor(s, rules.stays ?? [])?.price ?? null }));
  const known = stays.map(({ price }) => price && toEuros(price, rules.rates));
  // Without a concert nobody knows where, but one sleeps
  const nights = picks.length > 0 ? stays.reduce((all, s) => all + s.nights, 0) : dayCount(plan) - 1;
  const usual = nights - stays.reduce((all, s, i) => all + (known[i] === null ? 0 : s.nights), 0);
  const housing = Math.round(usual * rules.nightEuros + known.reduce<number>((all, e) => all + (e ?? 0), 0));
  const { there, back, rides: between, fare, paid, unrated } = pricedWays(plan, rules);
  const inEuros = (c: TripConcert): number | null => c.ticket && toEuros(c.ticket, rules.rates);
  const open = [there, back].filter((w) => w !== null);
  const guess = (list: typeof open) => list.reduce((sum, w) => sum + w.euros, 0);
  const isTo = (t: Ticket) => t.legs.some((l) => l.start === 'home' || l.end === 'home');
  const sum = (list: Ticket[]) => list.reduce((all, t) => all + ticketEuros(t, rules.rates)!, 0);
  const ways = Math.round(sum(paid.filter(isTo)) + (fare === null ? guess(open) : fare + guess(open.filter((w) => w.by === 'land'))));
  const rides = Math.round(sum(paid.filter((t) => !isTo(t))) + between.reduce((all, r) => all + (r.hours === Infinity ? 0 : r.euros), 0));
  const tickets = Math.round(picks.reduce((sum, c) => sum + (inEuros(c) ?? 0), 0));
  const foreign = [...paid.map(priceOf), ...picks.map((c) => c.ticket), ...stays.map((s) => s.price)].filter((p): p is Money => p !== null && p.currency !== 'EUR');
  const converted = foreign.some((p) => toEuros(p, rules.rates) !== null);
  const loose = [...chosenFor(plan, rules, rules.tickets ?? []).loose.map(priceOf), ...looseStays(staysOf(plan, rules), rules.stays ?? []).map((s) => s.price)].filter((p) => p !== null);
  return { loose, ways, rides, nights, housing, tickets, total: ways + rides + housing + tickets, converted, unpriced: picks.filter((c) => inEuros(c) === null), unrated: [...unrated, ...stays.flatMap((s, i) => (s.price && known[i] === null ? [s.price] : []))] };
}

/** The tickets whose price is known, and the ways that are left to estimate. */
function pricedWays(plan: Plan, rules: Pick<CostRules, 'today' | 'fare' | 'tickets' | 'rideHours' | 'rates'>) {
  const both = waysOf(plan);
  const ends = waysThere(plan);
  const { of } = chosenFor(plan, rules, rules.tickets ?? []);
  const paid = new Set<Ticket>();
  const unrated = new Set<Ticket>();
  const has = (way: Parameters<typeof of>[0]): boolean => {
    const ticket = of(way)?.ticket;
    if (!ticket) return false;
    if (ticketEuros(ticket, rules.rates) === null) {
      if (priceOf(ticket)) unrated.add(ticket);
      return false;
    }
    paid.add(ticket);
    return true;
  };
  const there = both && !has(ends!.there) ? both.there : null;
  const back = both && !has(ends!.back) ? both.back : null;
  const rides = ridesOf(plan.picks, rules).filter((r) => !has({ start: r.from.key, end: r.to.key, day: r.day }));
  // It is one price for all the flights
  const all = both && (there || both.there.by === 'land') && (back || both.back.by === 'land');
  return { there, back, rides, fare: all ? fareNow(plan, rules.fare, rules.today) : null, paid: Array.from(paid), unrated: Array.from(unrated, (t) => priceOf(t)!) };
}

/** What another concert would change of the plan: "travel +€40", or whose place it would take. */
export function swapText({ picks, gone, why }: Pick<Swap, 'picks' | 'gone' | 'why'>, plan: Plan, rules: CostRules): string {
  if (gone.length > 0) return `instead of ${listed(gone.map((g) => g.who))}: ${why}`;
  // Without the prices of what is found or chosen: those of the others aren't known
  const [now, then] = [plan.picks, picks].map((picks) => costsOf({ ...plan, picks }, { ...rules, fare: null, tickets: [] }));
  const extra = then.ways + then.rides - now.ways - now.rides;
  return extra === 0 ? 'nothing more to travel' : `travel ${extra > 0 ? '+' : '−'}${euros(Math.abs(extra))}`;
}

/** What the price of the flights is based on. */
export function waysBasis(plan: Plan, rules: Pick<CostRules, 'fare' | 'today' | 'tickets' | 'rideHours' | 'rates'>): string {
  const both = waysOf(plan);
  if (!both) return '';
  const open = pricedWays(plan, rules);
  const { fare } = rules;
  if (!open.there && !open.back) return 'The ways there and back cost what you chose.';
  const seen = open.fare === null ? null : `what ${fare!.live ? 'was on sale' : 'others found'} for these days on ${dayText(fare!.prices[fare!.prices.length - 1].day)}`;
  if (!open.there || !open.back) {
    const [chosen, left] = open.there ? ['back', 'there'] : ['there', 'back'];
    return seen ? `The way ${chosen} costs what you chose, the flight ${left} ${seen}.` : `The way ${chosen} costs what you chose, the way ${left} is estimated.`;
  }
  if (seen) {
    const air = byAir(plan);
    return `Flights cost ${seen}.${air.there && air.back ? '' : ' The way by train or bus is a guess from the distance.'}`;
  }
  const { there, back } = both;
  if (there.by === 'land' && back.by === 'land') return 'By train or bus, a guess from the distance.';
  const guesses = [there, back].filter((w) => w.basis === 'guess').length;
  if (guesses === 2) return 'Flights are a guess from the distance: nobody has seen a fare yet.';
  const half = 'Each way counts as half of a return fare seen lately, single tickets may cost more or less.';
  if (guesses === 1) return `${half} One of the two is a guess from the distance.`;
  return there === back && there.fareDays ? `Flights cost what somebody saw lately for ${daysText(there.fareDays)}.` : half;
}

/** The same of the rides between the cities. */
export function ridesBasis(plan: Plan, rules: Pick<CostRules, 'fare' | 'today' | 'tickets' | 'rideHours' | 'rates'>): string {
  const [all, open] = [ridesOf(plan.picks, rules).length, pricedWays(plan, rules).rides.length];
  return all > 0 && open === 0 ? 'Rides between cities cost what you chose.' : `Rides between cities are worked out from the distance${open < all ? ', but for those you chose' : ''}.`;
}

/** And of housing. */
export function housingBasis(plan: Plan, rules: CostRules): string {
  const stays = staysOf(plan, rules);
  const paid = stays.filter((s) => { const p = paidFor(s, rules.stays ?? []); return p !== null && toEuros(p.price, rules.rates) !== null; }).length;
  const usual = `your usual ${euros(rules.nightEuros)} a night`;
  return paid === 0 ? `Housing is ${usual}.` : paid === stays.length ? 'Housing costs what you entered.' : `Housing costs what you entered, and ${usual} for the rest.`;
}
