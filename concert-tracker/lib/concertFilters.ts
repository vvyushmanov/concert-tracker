/**
 * The concerts page's filters (#13): what they are, how they live in the URL,
 * and which concerts pass them. Pure functions, no React.
 *
 * The URL is the state: `/?q=paris&when=90&cc=fr,de&wknd=1&saved=1&near=1&past=1&sort=recent`.
 * A default value is left out, so the plain page is `/`. Other keys (the open
 * concert, `concert=123`) are kept as they are.
 */

import { DAY_SECONDS, isUpcoming, lastDay } from './concertDates';
import { matchesSearch, type ListConcert, type SortKey } from './concertList';
import { isSaved, type ConcertStatus } from './concertStatus';

export const WHEN_OPTIONS = [0, 30, 90, 180] as const;
export type WhenDays = (typeof WHEN_OPTIONS)[number];

/** The sorts the page offers (lib/concertList has one more, by artist name). */
export const LIST_SORTS = ['date', 'playcount', 'recent', 'distance'] as const satisfies readonly SortKey[];
export type ListSort = (typeof LIST_SORTS)[number];

export interface ConcertFilters {
  /** Search text, as typed. */
  q: string;
  /** Only concerts that start within this many days from today; 0 is any time. */
  when: WhenDays;
  /** Country codes, lower case; empty is every country. */
  cc: string[];
  /** Only concerts with a Friday, Saturday or Sunday among their days. */
  wknd: boolean;
  /** Only saved concerts: interested or going. */
  saved: boolean;
  /** Only concerts closer to home (#38). Means nothing without a home city: see withoutHome(). */
  near: boolean;
  /** Show past concerts under the upcoming ones. */
  past: boolean;
  sort: ListSort;
}

export const DEFAULT_FILTERS: ConcertFilters = {
  q: '',
  when: 0,
  cc: [],
  wknd: false,
  saved: false,
  near: false,
  past: false,
  sort: 'date',
};

/** The URL keys this module owns. */
export const FILTER_KEYS = ['q', 'when', 'cc', 'wknd', 'saved', 'near', 'past', 'sort'] as const;

interface ParamsLike {
  get(name: string): string | null;
}

/** Read the filters from the URL; anything unknown or malformed is the default. */
export function parseFilters(params: ParamsLike): ConcertFilters {
  const when = Number(params.get('when'));
  const sort = params.get('sort');
  const cc = (params.get('cc') ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z]{2}$/.test(s));
  return {
    q: params.get('q') ?? '',
    when: (WHEN_OPTIONS as readonly number[]).includes(when) ? (when as WhenDays) : 0,
    cc: Array.from(new Set(cc)),
    wknd: params.get('wknd') === '1',
    saved: params.get('saved') === '1',
    near: params.get('near') === '1',
    past: params.get('past') === '1',
    sort: (LIST_SORTS as readonly string[]).includes(sort ?? '') ? (sort as ListSort) : 'date',
  };
}

/**
 * Write the filters into a copy of `base` (the current query), leaving its
 * other keys alone. Defaults are removed, so a reset gives a clean URL.
 */
export function filtersToParams(f: ConcertFilters, base?: string | URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base);
  for (const k of FILTER_KEYS) p.delete(k);
  const q = f.q.trim() ? f.q : '';
  if (q) p.set('q', q);
  if (f.when) p.set('when', String(f.when));
  if (f.cc.length) p.set('cc', f.cc.join(','));
  if (f.wknd) p.set('wknd', '1');
  if (f.saved) p.set('saved', '1');
  if (f.near) p.set('near', '1');
  if (f.past) p.set('past', '1');
  if (f.sort !== 'date') p.set('sort', f.sort);
  return p;
}

/** How many filters narrow the list (search and sort don't count; "past" adds, it doesn't narrow). */
export function activeFilterCount(f: ConcertFilters): number {
  return (f.when ? 1 : 0) + f.cc.length + (f.wknd ? 1 : 0) + (f.saved ? 1 : 0) + (f.near ? 1 : 0);
}

/** The filters for a user with no home city: a link's `near` and `sort=distance` do nothing. */
export function withoutHome(f: ConcertFilters): ConcertFilters {
  return { ...f, near: false, sort: f.sort === 'distance' ? 'date' : f.sort };
}

/** Does any of the concert's days (the first week of a long one) fall on Friday, Saturday or Sunday? */
export function hasWeekendDay(c: { dateStart: number; dateEnd?: number | null }): boolean {
  const end = Math.min(lastDay(c), c.dateStart + 6 * DAY_SECONDS);
  for (let t = c.dateStart; t <= end; t += DAY_SECONDS) {
    const wd = new Date(t * 1000).getUTCDay();
    if (wd === 0 || wd === 5 || wd === 6) return true;
  }
  return false;
}

export interface FilterableConcert extends ListConcert {
  dateEnd?: number | null;
  status: ConcertStatus;
  near?: boolean;
  countryObj?: { name?: string | null; code?: string | null } | null;
}

/** A filter left out of the check: to count what choosing it would give. */
export type FilterFacet = 'when' | 'cc' | 'wknd' | 'saved' | 'near';

/**
 * Does the concert pass the filters? `today` is midnight UTC of the viewer's
 * day. "When" limits only upcoming concerts: a past one passes it.
 */
export function matchesFilters(
  c: FilterableConcert,
  f: ConcertFilters,
  today: number,
  skip?: FilterFacet
): boolean {
  if (f.q && !matchesSearch(c, f.q)) return false;
  if (skip !== 'when' && f.when && isUpcoming(c, today) && c.dateStart > today + f.when * DAY_SECONDS) return false;
  if (skip !== 'cc' && f.cc.length && !f.cc.includes((c.countryObj?.code ?? '').toLowerCase())) return false;
  if (skip !== 'wknd' && f.wknd && !hasWeekendDay(c)) return false;
  if (skip !== 'saved' && f.saved && !isSaved(c.status)) return false;
  if (skip !== 'near' && f.near && !c.near) return false;
  return true;
}

export interface CountryOption {
  code: string;
  name: string;
  /** Concerts in this country that pass the other filters. */
  count: number;
}

/**
 * Every country among the concerts, with how many would show if it were
 * chosen (the country filter itself left out). Most concerts first, then by name.
 */
export function countryOptions(concerts: FilterableConcert[], f: ConcertFilters, today: number): CountryOption[] {
  const by = new Map<string, CountryOption>();
  for (const c of concerts) {
    const code = (c.countryObj?.code ?? '').toLowerCase();
    if (!code) continue;
    let o = by.get(code);
    if (!o) {
      o = { code, name: c.countryObj?.name ?? code.toUpperCase(), count: 0 };
      by.set(code, o);
    }
    if (matchesFilters(c, f, today, 'cc')) o.count += 1;
  }
  return Array.from(by.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
