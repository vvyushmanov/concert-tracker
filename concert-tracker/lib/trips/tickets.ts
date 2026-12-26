/**
 * What the user chose for the ways of a trip (#358): a flight, a train or a bus, out of what was found or entered by
 * hand. Each one names the way it is for, so one that the plan has no such way for any more is still known. Pure
 * functions, for server and browser. Kept as JSON in Trip.tickets.
 */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { parseMoney, toEuros, type Money, type Rates } from '@/lib/currencies';
import { formatHours } from '@/lib/flights/view';
import { GROUND_KM_PER_HOUR, isWeekend, ridesOf, type Plan, type TripConcert, type TripRules, type Way } from './rules';
import type { Connection, End, Known } from './timetable';
import { dayText, plural } from './view';

/** A way of the plan: there, back or between two cities, on its day. */
export interface Stretch {
  start: End;
  end: End;
  /** Midnight UTC. */
  day: number;
}
/** Times are those of each place. */
export interface Journey {
  /** "18:10". */
  leaves: string;
  arrives: string;
  /** Days later that it arrives. */
  nights: number;
  /** Null: not known, of one that was entered by hand. */
  minutes: number | null;
  changes: number | null;
  /** Stations, or airports by their code. */
  from: string;
  to: string;
  /** "TP 1234", "RJX 52". */
  lines: string[];
}
/** Of a train or bus chosen while the timetables of its day weren't out: the day its times are of (#386). */
interface Like { like?: number }
export type TicketLeg = Stretch & Journey & Like;
export interface Ticket {
  by: 'air' | 'land';
  /** Two of a ticket there and back. */
  legs: TicketLeg[];
  /** For one person, all of it, as it was on sale. Null: not known, or `price` says it. */
  euros: number | null;
  /** What the user says they paid (#391). */
  price?: Money;
  /** Of the airline. */
  name: string | null;
  link: string | null;
}
export type TicketFor<E> = Omit<Ticket, 'legs'> & { legs: (Journey & Like & { start: E; end: E; day: number })[] };
/** On sale: what becomes a ticket when it is chosen. */
export interface FlightOffer {
  euros: number;
  name: string | null;
  legs: Journey[];
}

/** More than any trip has. */
export const MAX_TICKETS = 20;
const MAX_BYTES = 60_000; // TEXT
export const MAX_EUROS = 100_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown, most: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= most;
const isDay = (v: unknown): v is number => isCount(v, 2 ** 31 - 1) && v % DAY === 0;
const isEnd = (v: unknown): v is End => v === 'home' || (isCount(v, 2 ** 31 - 1) && v > 0);
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const text = (v: unknown, most: number): string | undefined => (typeof v === 'string' && v.trim().length <= most ? v.trim() : undefined);
/** An address one may be sent to. */
export function linkFrom(v: unknown): string | null {
  const link = text(v, 2000);
  return link && URL.canParse(link) && new URL(link).protocol === 'https:' ? link : null;
}

export function parseJourney(v: unknown): Journey | null {
  if (!isObject(v)) return null;
  const { leaves, arrives, nights, minutes = null, changes = null, lines } = v;
  const [from, to] = [text(v.from, 100), text(v.to, 100)];
  if (!isTime(leaves) || !isTime(arrives) || !isCount(nights, 3) || from === undefined || to === undefined) return null;
  if ((minutes !== null && !isCount(minutes, 10_000)) || (changes !== null && !isCount(changes, 20))) return null;
  if (!Array.isArray(lines) || lines.length > 10) return null;
  const names = lines.map((l) => text(l, 60));
  return names.some((l) => !l) ? null : { leaves, arrives, nights, minutes, changes, from, to, lines: names as string[] };
}

/** One ticket as sent by the browser, without what doesn't belong to it. */
export function parseTicket(v: unknown): Ticket | null {
  if (!isObject(v) || (v.by !== 'air' && v.by !== 'land') || !Array.isArray(v.legs) || v.legs.length < 1 || v.legs.length > 2) return null;
  const { by, euros = null, name = null, link = null } = v;
  const price = v.price === undefined ? undefined : parseMoney(v.price);
  if (price === null) return null;
  if ((euros !== null && !isCount(euros, MAX_EUROS)) || (name !== null && !text(name, 100)) || (link !== null && !linkFrom(link))) return null;
  const legs = v.legs.map((l): TicketLeg | null => {
    const journey = parseJourney(l);
    if (journey && by === 'air') for (const end of ['from', 'to'] as const) if (/^[a-z]{3}$/i.test(journey[end])) journey[end] = journey[end].toUpperCase();
    if (!journey || !isEnd(l.start) || !isEnd(l.end) || l.start === l.end || !isDay(l.day) || (l.like !== undefined && !isDay(l.like))) return null;
    return { start: l.start, end: l.end, day: l.day, ...journey, ...(l.like !== undefined && { like: l.like }) };
  });
  if (legs.some((l) => l === null)) return null;
  return { by, legs: legs as TicketLeg[], euros, name: name === null ? null : text(name, 100)!, link: link === null ? null : linkFrom(link), ...(price && { price }) };
}
/** What it costs, in the currency it was paid in. Null: not known. */
export const priceOf = ({ price, euros }: Pick<Ticket, 'price' | 'euros'>): Money | null => price ?? (euros === null ? null : { amount: euros, currency: 'EUR' });
/** Null: not known, or there is no rate for its currency. */
export function ticketEuros(ticket: Pick<Ticket, 'price' | 'euros'>, rates: Rates | undefined): number | null {
  const price = priceOf(ticket);
  return price && toEuros(price, rates);
}
/** Null: that is no list of tickets. */
export function parseTickets(v: unknown): Ticket[] | null {
  if (!Array.isArray(v) || v.length > MAX_TICKETS) return null;
  const list = v.map(parseTicket);
  return list.some((t) => t === null) || new TextEncoder().encode(JSON.stringify(list)).length > MAX_BYTES ? null : (list as Ticket[]);
}
export const storeTickets = (tickets: Ticket[]): string | null => (tickets.length > 0 ? JSON.stringify(tickets) : null);
/** As they are stored. */
export function readTickets(stored: string | null): Ticket[] {
  try {
    return parseTickets(JSON.parse(stored ?? '[]')) ?? [];
  } catch {
    return [];
  }
}

export const wayKey = ({ start, end, day }: Stretch): string => `${start}>${end} ${day}`;

/** There and back. */
export const waysThere = ({ out, back, picks }: Plan): { there: Stretch; back: Stretch } | null =>
  picks.length === 0 ? null : { there: { start: 'home', end: picks[0].city.key, day: out }, back: { start: picks[picks.length - 1].city.key, end: 'home', day: back } };

export interface Chosen {
  of: (way: Stretch) => { ticket: Ticket; leg: TicketLeg } | null;
  /** Those the plan has no such way for any more, a part of them at least. */
  loose: Ticket[];
}
/** With other ends: a backup names cities where the database has numbers. A ticket with an end `to` doesn't know is left out. */
export const withEnds = <A, B>(tickets: TicketFor<A>[], to: (end: A) => B | null): TicketFor<B>[] => tickets.flatMap((t) => {
  const legs = t.legs.map((l) => ({ ...l, start: to(l.start), end: to(l.end) }));
  return legs.some((l) => l.start === null || l.end === null) ? [] : [{ ...t, legs: legs as TicketFor<B>['legs'] }];
});

/** Which ticket is for which way. Of two for the same one the later counts. */
export function chosenFor(plan: Plan, rules: Pick<TripRules, 'rideHours'>, tickets: Ticket[]): Chosen {
  const ends = waysThere(plan);
  const ways = ends ? [ends.there, ends.back, ...ridesOf(plan.picks, rules).map((r) => ({ start: r.from.key, end: r.to.key, day: r.day }))] : [];
  const open = new Set(ways.map(wayKey));
  const found = new Map<string, { ticket: Ticket; leg: TicketLeg }>();
  const loose: Ticket[] = [];
  for (const ticket of [...tickets].reverse()) {
    if (!ticket.legs.every((l) => open.has(wayKey(l)))) {
      loose.unshift(ticket);
      continue;
    }
    for (const leg of ticket.legs) {
      open.delete(wayKey(leg));
      found.set(wayKey(leg), { ticket, leg });
    }
  }
  return { of: (way) => found.get(wayKey(way)) ?? null, loose };
}
/** Is a flight there or back chosen? Then its price is what it is. */
export function flightChosen(plan: Plan, tickets: Ticket[]): boolean {
  const ends = waysThere(plan);
  if (!ends) return false;
  const { of } = chosenFor(plan, { rideHours: Infinity }, tickets);
  return [ends.there, ends.back].some((w) => of(w)?.ticket.by === 'air');
}

/** With one more, instead of those for the same ways, and of `old`: the one it was before a change. */
export function withTicket(tickets: Ticket[], ticket: Ticket, old: Ticket | null = null): Ticket[] {
  const ways = new Set(ticket.legs.map(wayKey));
  return [...tickets.filter((t) => t !== old && !t.legs.some((l) => ways.has(wayKey(l)))), ticket];
}

/** What is said once it is chosen or taken away: "Flight TP 1234", "RJX 52". */
export const ticketName = ({ by, legs }: Ticket): string => [by === 'air' && 'Flight', legs.map((l) => l.lines.join(', ')).filter(Boolean).join(' and ') || (by === 'land' && 'Train or bus')].filter(Boolean).join(' ');

/** `like`: the day the connection is of, when that isn't the way's. */
export const rideTicket = ({ leaves, arrives, nights, minutes, changes, from, to, lines }: Connection, { start, end, day }: Stretch, like: number | null = null): Ticket =>
  ({ by: 'land', legs: [{ start, end, day, leaves, arrives, nights, minutes, changes, from, to, lines, ...(like !== null && { like }) }], euros: null, name: null, link: null });
export const ticketOf = (offer: FlightOffer, ways: Stretch[]): Ticket =>
  ({ by: 'air', legs: offer.legs.map((l, i) => ({ start: ways[i].start, end: ways[i].end, day: ways[i].day, ...l })), euros: offer.euros, name: offer.name, link: null });

/** What is to be said of a connection of another day, until the timetables of its own have it. Whoever gives it other times by hand has looked. */
export function likeText(leg: TicketLeg, known: Known | undefined): string {
  if (leg.like === undefined || known === undefined) return '';
  const out = known.like === null && Array.isArray(known.times) ? known.times : [];
  if (out.some((c) => c.leaves === leg.leaves && c.arrives === leg.arrives && c.nights === leg.nights && c.lines.join() === leg.lines.join())) return '';
  return `${out.length > 0 ? 'We don’t find it in the timetables of this day' : `Its times are those of ${dayText(leg.like)}`}: look again before you buy`;
}

const later = (nights: number): string => (nights === 0 ? '' : nights === 1 ? ' the next day' : ` ${nights} days later`);
/** "18:10 – 22:38 · 4.5 h, direct", as much of it as is known. */
export function journeyText(j: Journey, by: Ticket['by']): string {
  const how = [j.minutes !== null && formatHours(j.minutes), j.changes !== null && (j.changes === 0 ? 'direct' : plural(j.changes, by === 'air' ? 'stop' : 'change'))].filter(Boolean);
  return `${j.leaves} – ${j.arrives}${later(j.nights)}${how.length > 0 ? ` · ${how.join(', ')}` : ''}`;
}
/** "TP 1234: LIS → VIE". */
export function linesOf(j: Journey): string {
  const places = [j.from, j.to].filter(Boolean).join(' → ');
  return [j.lines.join(', '), places].filter(Boolean).join(': ');
}
/** The first concert may be on the day one gets there: doors, and the way from the station or an airport as near as most. */
const CONCERT = 18 * 60;
const NEAR_AIRPORT_KM = 30;
/** What one gets there for: the day it begins, and what is known of its airports. */
export type InTimeFor = Pick<TripConcert, 'day'> & { way?: Pick<Way, 'to' | 'airportKm' | 'kmFrom'> };
/** What is wrong with it for this concert. */
export function lateFor({ day, nights, arrives, to }: Pick<TicketLeg, 'day' | 'nights' | 'arrives' | 'to'>, { day: concert, way }: InTimeFor): string {
  const there = day + nights * DAY;
  const [h, m] = arrives.split(':').map(Number);
  const km = way?.kmFrom?.[to] ?? (way?.to === to ? way.airportKm : 0);
  const late = (minutes: number) => there > concert || (there === concert && h * 60 + m + minutes > CONCERT);
  if (late(0)) return `There at ${arrives}${later(nights)}, too late for the concert`;
  return late((Math.max(0, km - NEAR_AIRPORT_KM) / GROUND_KM_PER_HOUR) * 60) ? `Lands at ${arrives}${later(nights)}, ${Math.round(km)} km from the city: too late for the concert` : '';
}
/** On a work day one leaves after work, or is there before it. */
export const atWork = (leg: Pick<TicketLeg, 'day' | 'nights' | 'leaves' | 'arrives'>): boolean =>
  !isWeekend(leg.day) && leg.leaves < '17:00' && !(leg.nights === 0 && leg.arrives <= '10:00');

/** An airport and a flight number, as the sellers know them: then one can ask where it is sold. */
export const isFlight = ({ by, legs }: Ticket): boolean =>
  by === 'air' && legs.every((l) => [l.from, l.to].every((a) => /^[A-Z]{3}$/.test(a)) && l.lines.length > 0 && l.lines.every((n) => /^[A-Z0-9]{2} \d{1,4}$/.test(n)));
