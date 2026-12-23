/** Where to look up a flight, a train or a bus of a trip (#216). Pure functions. */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { searchUrl } from '@/lib/flights/view';
import type { City } from './rides';
import { ridesOf, waysOf, type Plan, type TripRules } from './rules';

export interface SearchLink {
  text: string;
  href: string;
}

const ddmm = (day: number): string => new Date(day * 1000).toISOString().slice(5, 10).split('-').reverse().join('');
/** One way on Aviasales, for one person. */
const oneWay = (from: string, day: number, to: string): string => `https://www.aviasales.com/search/${from}${ddmm(day)}${to}1`;
const transit = (from: string, to: string): string =>
  `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', origin: from, destination: to, travelmode: 'transit' })}`;
/** "Wien, Austria": there is a Praha in more than one country. */
const place = (c: City): string => [c.name, c.countryName].filter(Boolean).join(', ');

/** Every way of the plan, in its order. `home`: "Lisbon, Portugal". */
export function searchLinks(plan: Plan, home: string, rules: Pick<TripRules, 'rideHours'>): SearchLink[] {
  const both = waysOf(plan);
  if (!both) return [];
  const [first, last] = [plan.picks[0], plan.picks[plan.picks.length - 1]];
  const { there, back } = both;
  const rides = ridesOf(plan.picks, rules).map((r) => ({ text: `${r.from.name} to ${r.to.name}`, href: transit(place(r.from), place(r.to)) }));
  if (there.from && there.to && there.from === back.from && there.to === back.to) {
    return [{ text: 'Flights there and back', href: searchUrl(there.from, there.to, plan.out, plan.back) }, ...rides];
  }
  const outward = there.by === 'land' ? transit(home, place(first.city)) : there.from && there.to && oneWay(there.from, plan.out, there.to);
  const homeward = back.by === 'land' ? transit(place(last.city), home) : back.from && back.to && oneWay(back.to, plan.back, back.from);
  return [
    ...(outward ? [{ text: there.by === 'land' ? `Home to ${first.city.name}` : 'Flight there', href: outward }] : []),
    ...rides,
    ...(homeward ? [{ text: back.by === 'land' ? `${last.city.name} to home` : 'Flight back', href: homeward }] : []),
  ];
}
