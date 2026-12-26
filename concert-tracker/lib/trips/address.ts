/**
 * A plan in the page's address (#216): `?must=12&len=week&out=2027-02-06&back=2027-02-14&with=12,15`.
 * Without days it is the best version around the `must` concerts; the card on a concert links to
 * that. A saved trip (#217) has the same parts. Pure functions.
 */
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { NEAR_DAYS } from './nearDays';
import { byDay, dayCount, DAYS_OPTIONS, firstVersion, LENGTHS, versions, type Length, type Plan, type TripConcert, type TripDays, type TripRules, type Version } from './rules';

export interface Address {
  must: number[];
  length: Length | null;
  /** Null: not chosen by hand. */
  days: TripDays | null;
  picks: number[];
}

/** More than any trip has. */
export const MAX_IDS = 40;
/** Longer than any limit: a wrong address must not draw a year. */
export const MAX_DAYS = 31;

const ids = (text: string | null): number[] =>
  Array.from(new Set((text ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31))).slice(0, MAX_IDS);

export function readAddress(query: { get(key: string): string | null }): Address {
  const out = parseDayKey(query.get('out') ?? '');
  const back = parseDayKey(query.get('back') ?? '');
  const length = query.get('len') as Length;
  const isTrip = out !== null && back !== null && back > out && back - out < MAX_DAYS * DAY && out >= 0 && back < 2 ** 31; // as the database keeps days
  return {
    must: ids(query.get('must')),
    length: LENGTHS.includes(length) ? length : null,
    days: isTrip ? { out, back } : null,
    picks: ids(query.get('with')),
  };
}

export function writeAddress({ must, length, days, picks }: Address): string {
  const parts = [
    must.length > 0 && `must=${must.join(',')}`,
    length && `len=${length}`,
    days && `out=${concertDayKey(days.out)}&back=${concertDayKey(days.back)}`,
    days && picks.length > 0 && `with=${picks.join(',')}`,
  ];
  return parts.filter(Boolean).join('&');
}

export const planHref = (address: Address): string => `/trips/plan?${writeAddress(address)}`;

export interface OpenPlan {
  must: TripConcert[];
  /** Empty without a must. */
  versions: Version[];
  /** Which of them it is, or was before the user changed it; null: there is none. */
  length: Length | null;
  plan: Plan | null;
  /** Concerts of the plan whose days are others now. */
  moved: TripConcert[];
}

const lengthOf = (days: TripDays): Length => (dayCount(days) < 7 ? 'short' : dayCount(days) < 13 ? 'week' : 'two');

/**
 * The plan an address means. One with days stays as it was made, also when a flight takes longer now
 * or the trip has begun: only a concert that isn't on those days any more is left out. `around`:
 * versions(), or what remembers them. `saved`: the days stay also when the trip is over and nothing is left of it.
 */
export function openPlan(
  address: Address, concerts: TripConcert[], rules: TripRules,
  around: (must: TripConcert[]) => Version[] = (must) => (must.length > 0 ? versions(concerts, rules, must) : []),
  saved = false,
): OpenPlan {
  const known = new Map(concerts.map((c) => [c.id, c]));
  const find = (list: number[]) => byDay(list.flatMap((id) => known.get(id) ?? []));
  const named = find(address.must);
  const { days } = address;
  const picks: TripConcert[] = [];
  if (days) for (const c of find(address.picks)) if (c.day >= days.out && c.last <= days.back && !picks.some((p) => c.day <= p.last)) picks.push(c);
  if (days && (saved || days.back > rules.today || picks.length > 0)) {
    const must = named.filter((c) => picks.includes(c));
    return { must, versions: around(must), length: address.length ?? lengthOf(days), plan: { ...days, picks }, moved: find(address.picks).filter((c) => !picks.includes(c)) };
  }
  const list = around(named);
  const chosen = list.find((v) => v.length === address.length && v.plan) ?? (list.length > 0 ? firstVersion((l) => list.find((v) => v.length === l)!) : null);
  return { must: named, versions: list, length: chosen?.length ?? null, plan: chosen?.plan ?? null, moved: [] };
}

/** A plan also names what is on just before and after its days (#406). */
const NEAR = NEAR_DAYS * DAY;
/** The longest trip that has a concert on its first or last day reaches this far from it, and what is near it. */
const AROUND = Math.max(...DAYS_OPTIONS) * DAY + NEAR;

/** The days whose concerts a plan needs, for its versions and for changes by hand. */
export function daysNeeded(must: { day: number; last: number }[], { days, picks }: Pick<Address, 'days' | 'picks'>, today: number): TripDays {
  const near = picks.length > 0 ? NEAR : 0;
  return {
    out: Math.max(today, Math.min(...must.map((c) => c.day - AROUND), days ? days.out - near : Infinity)),
    back: Math.max(...must.map((c) => c.last + AROUND), days ? days.back + near : 0),
  };
}
