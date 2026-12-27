/** A trip in words (#216). Pure functions, for server and browser. */
import { format } from 'date-fns';
import { concertDay } from '@/lib/concertDates';
import { euros, formatHours } from '@/lib/flights/view';
import { formatPrice } from '@/lib/concertRow';
import type { City } from './rides';
import { dayCount, isWeekend, type Going, type Plan, type TripConcert, type TripDays, type Way } from './rules';

/** Its city was changed at the source, and has no coordinates yet. */
export const nowhereText = (c: { who: string; city: string }): string => `${c.who} is in ${c.city} now, and we don’t know yet where that is, so the plan is without it`;
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** An estimate, as every price of a trip is. */
export const about = (n: number): string => `~${euros(Math.round(n))}`;

/** "Sat 6 Feb". */
export const dayText = (day: number): string => format(concertDay(day), 'EEE d MMM');
/** "6 – 14 Feb", "30 Jan – 7 Feb"; with `year`, "6 – 14 Feb 2027". */
export function daysText({ out, back }: TripDays, year = false): string {
  const [a, b] = [concertDay(out), concertDay(back)];
  return `${format(a, format(a, 'yyyy-MM') === format(b, 'yyyy-MM') ? 'd' : 'd MMM')} – ${format(b, year ? 'd MMM yyyy' : 'd MMM')}`;
}

/** The cities in the order of the trip, each once in a row. Two spellings are one city. */
export const citiesOf = (picks: { city: Pick<City, 'key' | 'name'> }[]): string[] => picks.filter((c, i) => c.city.key !== picks[i - 1]?.city.key).map((c) => c.city.name);

/** "A", "A and B", "A, B and C". */
export const listed = (words: string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/** What a trip is called until the user says otherwise: "Wien in February", "Wien and Praha", "Wien, Praha and 2 more". */
export function tripName({ out, picks }: { out: number; picks: { day: number; city: Pick<City, 'key' | 'name'> }[] }): string {
  const cities = picks.filter((c, i) => picks.findIndex((p) => p.city.key === c.city.key) === i).map((c) => c.city.name);
  if (cities.length < 2) return `${cities[0] ?? 'Trip'} in ${format(concertDay(picks[0]?.day ?? out), 'MMMM')}`;
  return listed(cities.length > 3 ? [...cities.slice(0, 2), `${cities.length - 2} more`] : cities);
}

/** "9 days · 3 concerts · both flights on a weekend". */
export function factsText(plan: Plan): string {
  const parts = [plural(dayCount(plan), 'day'), plural(plan.picks.length, 'concert')];
  const [first, last] = [plan.picks[0], plan.picks[plan.picks.length - 1]];
  if (first && first.way.by === 'air' && last.way.by === 'air') {
    const work = [plan.out, plan.back].filter((d) => !isWeekend(d)).length;
    parts.push(work === 0 ? 'both flights on a weekend' : work === 1 ? 'one flight on a work day' : 'both flights on work days');
  }
  return parts.join(' · ');
}

/** What the user is going to on days of the trip, but not on it. */
export const missedText = (list: Going[]): string => `Not on this trip, though you are going: ${listed(list.map((g) => `${g.who} in ${g.city}, ${dayText(g.day)}`))}.`;

/** "~3.5 h by plane", "~1.6 h by train or bus". */
export const wayText = (way: Way): string => `${way.basis === 'guess' ? '~' : ''}${formatHours(way.hours * 60)} by ${way.by === 'air' ? 'plane' : 'train or bus'}`;

/** "~3.8 h", "~3 h". */
export const rideText = (hours: number): string => `~${Number(hours.toFixed(1))} h`;

/** After a sum: how many of its concerts have no price in it. " + 2 tickets". */
export const plusTickets = (unpriced: number): string => (unpriced > 0 ? ` + ${plural(unpriced, 'ticket')}` : '');
/** "Ashen Meridian in Praha (900 CZK)": a ticket that isn't in the sum. */
export const unpricedText = (c: TripConcert): string => `${c.who} in ${c.city.name}${c.ticket ? ` (${formatPrice(c.ticket)})` : ''}`;
