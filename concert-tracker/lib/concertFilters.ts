/**
 * The concerts page's filters (#13): what they are, how they live in the URL,
 * and which concerts pass them. Pure functions, no React.
 *
 * The URL is the state: `/?lens=saved&q=paris&when=90&cc=fr,de&wknd=1&past=1&sort=recent`.
 * A default value is left out, so the plain page is `/`. Other keys (the open
 * concert, `concert=123`) are kept as they are.
 */

import { DAY_SECONDS, isUpcoming, lastDay } from './concertDates';
import { matchesSearch, type ListConcert, type SortKey } from './concertList';
import { isSaved, type ConcertStatus } from './concertStatus';
import type { News } from './news';
import { TOUR_SORTS, type TourSort } from './tours';

export const WHEN_OPTIONS = [0, 30, 90, 180] as const;
export type WhenDays = (typeof WHEN_OPTIONS)[number];

/** The sorts the page offers (lib/concertList has one more, by artist name). */
export const LIST_SORTS = ['date', 'playcount', 'recent', 'distance'] as const satisfies readonly SortKey[];
export type ListSort = (typeof LIST_SORTS)[number];

/**
 * The lenses (#45): one-tap answers to "what's coming soon", "where can I
 * travel", "what did I pick" and "what's new". One at a time. "Coming up" is no
 * state of its own: it is `when=30` without another lens, so the card and the "30 days" chip
 * always agree.
 */
export const LENSES = ['soon', 'near', 'saved', 'new'] as const;
export type Lens = (typeof LENSES)[number];
/** The lenses the URL holds as `lens=`. */
export type UrlLens = Exclude<Lens, 'soon'>;
const URL_LENSES: readonly string[] = LENSES.filter((l) => l !== 'soon');

export interface ConcertFilters {
  /** Closer to home (#38), saved (interested or going) or new (#40); see activeLens() for "coming up". */
  lens: UrlLens | null;
  /** Search text, as typed. */
  q: string;
  /** Only concerts that start within this many days from today; 0 is any time. */
  when: WhenDays;
  /** Country codes, lower case; empty is every country. */
  cc: string[];
  /** Only concerts with a Friday, Saturday or Sunday among their days. */
  wknd: boolean;
  /** Show past concerts under the upcoming ones. */
  past: boolean;
  /** The sort the user chose; null is the default one, see sortOf(). */
  sort: ListSort | null;
  /** The same concerts by date, or grouped into tours (#44). */
  view: 'timeline' | 'tours';
  /** The chosen order of the tours, apart from the timeline's; null is the default one, see tourSortOf(). */
  tsort: TourSort | null;
}

export const DEFAULT_FILTERS: ConcertFilters = {
  lens: null,
  q: '',
  when: 0,
  cc: [],
  wknd: false,
  past: false,
  sort: null,
  view: 'timeline',
  tsort: null,
};

/** The URL keys this module owns. `saved` and `near` are only read: links from before the lenses. */
export const FILTER_KEYS = ['lens', 'q', 'when', 'cc', 'wknd', 'saved', 'near', 'past', 'sort', 'view', 'tsort'] as const;

interface ParamsLike {
  get(name: string): string | null;
}

/** Read the filters from the URL; anything unknown or malformed is the default. */
export function parseFilters(params: ParamsLike): ConcertFilters {
  const when = Number(params.get('when'));
  const sort = params.get('sort');
  const tsort = params.get('tsort');
  const lens = params.get('lens') ?? (params.get('saved') === '1' ? 'saved' : params.get('near') === '1' ? 'near' : '');
  const cc = (params.get('cc') ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[a-z]{2}$/.test(s));
  return {
    lens: URL_LENSES.includes(lens) ? (lens as UrlLens) : null,
    q: params.get('q') ?? '',
    when: (WHEN_OPTIONS as readonly number[]).includes(when) ? (when as WhenDays) : 0,
    cc: Array.from(new Set(cc)),
    wknd: params.get('wknd') === '1',
    past: params.get('past') === '1',
    sort: (LIST_SORTS as readonly string[]).includes(sort ?? '') ? (sort as ListSort) : null,
    view: params.get('view') === 'tours' ? 'tours' : 'timeline',
    tsort: (TOUR_SORTS as readonly string[]).includes(tsort ?? '') ? (tsort as TourSort) : null,
  };
}

/**
 * Write the filters into a copy of `base` (the current query), leaving its
 * other keys alone. Defaults are removed, so a reset gives a clean URL.
 */
export function filtersToParams(f: ConcertFilters, base?: string | URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base);
  for (const k of FILTER_KEYS) p.delete(k);
  if (f.lens) p.set('lens', f.lens);
  const q = f.q.trim() ? f.q : '';
  if (q) p.set('q', q);
  if (f.when) p.set('when', String(f.when));
  if (f.cc.length) p.set('cc', f.cc.join(','));
  if (f.wknd) p.set('wknd', '1');
  if (f.past) p.set('past', '1');
  if (f.sort) p.set('sort', f.sort);
  if (f.view === 'tours') p.set('view', f.view);
  if (f.tsort) p.set('tsort', f.tsort);
  return p;
}

/**
 * How many of the filters behind the "Filters" button narrow the list. The
 * search, the sort and the lens have their own place; "past" adds, it doesn't narrow.
 */
export function activeFilterCount(f: ConcertFilters): number {
  return (f.when ? 1 : 0) + f.cc.length + (f.wknd ? 1 : 0);
}

/** The order without a choice: the closest first with "closer to home", otherwise by date. */
export function defaultSort(f: ConcertFilters): ListSort {
  return f.lens === 'near' ? 'distance' : 'date';
}

/** The order of the list. */
export function sortOf(f: ConcertFilters): ListSort {
  return f.sort ?? defaultSort(f);
}

/** The order of the tours: the most listened first without a choice, the closest with "closer to home". */
export function tourSortOf(f: ConcertFilters): TourSort {
  return f.tsort ?? (f.lens === 'near' ? 'distance' : 'playcount');
}

export function activeLens(f: ConcertFilters): Lens | null {
  return f.lens ?? (f.when === 30 ? 'soon' : null);
}

/**
 * Tap a lens: it replaces the one that is on, or goes off when it is on. The
 * rest stays, a chosen sort included.
 */
export function toggleLens(f: ConcertFilters, lens: Lens): ConcertFilters {
  const was = activeLens(f);
  const next: ConcertFilters = { ...f, lens: null };
  if (was === 'soon') next.when = 0;
  if (was === lens) return next;
  if (lens === 'soon') return { ...next, when: 30 };
  return { ...next, lens };
}

/** Everything that narrows the list off; past concerts, the view and a chosen sort stay. */
export function clearedFilters(f: ConcertFilters): ConcertFilters {
  return { ...DEFAULT_FILTERS, past: f.past, sort: f.sort, view: f.view, tsort: f.tsort };
}

/** The filters for a user with no home city: a link's `lens=near` and `sort=distance` do nothing. */
export function withoutHome(f: ConcertFilters): ConcertFilters {
  return {
    ...f,
    lens: f.lens === 'near' ? null : f.lens,
    sort: f.sort === 'distance' ? null : f.sort,
    tsort: f.tsort === 'distance' ? null : f.tsort,
  };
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
  news?: News | null;
  countryObj?: { name?: string | null; code?: string | null } | null;
}

/** A filter left out of the check: to count what choosing it would give. */
export type FilterFacet = 'when' | 'cc' | 'wknd' | 'lens';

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
  if (skip !== 'lens' && f.lens === 'saved' && !isSaved(c.status)) return false;
  if (skip !== 'lens' && f.lens === 'near' && !c.near) return false;
  if (skip !== 'lens' && f.lens === 'new' && !c.news) return false;
  return true;
}

/** How many concerts each lens would show, with the search and the other filters as they are. */
export function lensCounts(concerts: FilterableConcert[], f: ConcertFilters, today: number): Record<Lens, number> {
  const count = (lens: Lens) => {
    const on = activeLens(f) === lens ? f : toggleLens(f, lens);
    return concerts.filter((c) => matchesFilters(c, on, today)).length;
  };
  return Object.fromEntries(LENSES.map((l) => [l, count(l)])) as Record<Lens, number>;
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
