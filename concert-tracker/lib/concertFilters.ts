/**
 * The filters of Concerts, Calendar and Map (#13): what they are, how they live in
 * the URL, and which concerts pass them. Pure functions, no React.
 *
 * The URL is the state: `/?lens=saved&q=paris&city=Lyon&when=90&cc=fr,de&fav=1&wknd=1&past=1&sort=recent`.
 * A default value is left out, so the plain page is `/`. Other keys (the open
 * concert, `concert=123`; the calendar's month, `month=2027-01`) are kept as they are,
 * and the links between the pages leave them out.
 *
 * The three pages have one state. The links between them carry all of it
 * (filterPageHref), and each page applies what it has a control for:
 *
 *   all three          q, city, cc, fav, wknd, lens=saved, lens=near
 *   Concerts, Calendar past
 *   Concerts           when, lens=new, sort, view, tsort
 *   Map                period, friends, shared
 *
 * Time is each page's own: "When" on the list, the month of the calendar, the map's
 * timeline. A page's Reset clears what that page applies; the rest waits in the URL
 * for its own page.
 */

import { concertDayKey, DAY_SECONDS, isUpcoming, lastDay, parseDayKey } from './concertDates';
import { inCity, matchesSearch, type ListConcert, type SortKey } from './concertList';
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

/** The map's periods, in days from today; the longest is the default one. */
export const PERIOD_DAYS = [7, 14, 30, 60, 90, 365] as const;
export type PeriodDays = (typeof PERIOD_DAYS)[number];
export const YEAR: PeriodDays = 365;
/** One of those, or the first and the last day of a period of the user's own (lib/concertDates.ts). */
export type Period = PeriodDays | [number, number];
/** As many friends as the map has colours for. */
export const MAX_FRIENDS = 5;

export interface ConcertFilters {
  /** Closer to home (#38), saved (interested or going) or new (#40); see activeLens() for "coming up". */
  lens: UrlLens | null;
  /** Search text, as typed. */
  q: string;
  /** Only concerts in this city (#191), as the source spells it; '' is every city. The search would find "Halle" in the name of a venue, too. */
  city: string;
  /** Only concerts that start within this many days from today; 0 is any time. */
  when: WhenDays;
  /** Country codes, lower case; empty is every country. */
  cc: string[];
  /** Only concerts with one of the user's favorite artists (#15). */
  fav: boolean;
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
  /** The map's period as chosen; see livePeriod(). */
  period: Period;
  /** Ids of the friends whose concerts the map shows too. */
  friends: number[];
  /** On the map, only concerts saved by a friend shown there as well. */
  shared: boolean;
}

export const DEFAULT_FILTERS: ConcertFilters = {
  lens: null,
  q: '',
  city: '',
  when: 0,
  cc: [],
  fav: false,
  wknd: false,
  past: false,
  sort: null,
  view: 'timeline',
  tsort: null,
  period: YEAR,
  friends: [],
  shared: false,
};

/** The URL keys this module owns. `saved` and `near` are only read: links from before the lenses. */
export const FILTER_KEYS = ['lens', 'q', 'city', 'when', 'cc', 'fav', 'wknd', 'saved', 'near', 'past', 'sort', 'view', 'tsort', 'period', 'friends', 'shared'] as const;

interface ParamsLike {
  get(name: string): string | null;
}

/** `period=30`, or `period=2027-01-05_2027-02-01`. */
function parsePeriod(s: string | null): Period {
  const days = PERIOD_DAYS.find((d) => String(d) === s);
  if (days) return days;
  const [first, last, ...more] = (s ?? '').split('_').map(parseDayKey);
  return first != null && last != null && first <= last && !more.length ? [first, last] : YEAR;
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
  const friends = (params.get('friends') ?? '').split(',').filter((s) => /^[1-9]\d{0,9}$/.test(s)).map(Number);
  return {
    lens: URL_LENSES.includes(lens) ? (lens as UrlLens) : null,
    q: params.get('q') ?? '',
    city: (params.get('city') ?? '').trim(),
    when: (WHEN_OPTIONS as readonly number[]).includes(when) ? (when as WhenDays) : 0,
    cc: Array.from(new Set(cc)),
    fav: params.get('fav') === '1',
    wknd: params.get('wknd') === '1',
    past: params.get('past') === '1',
    sort: (LIST_SORTS as readonly string[]).includes(sort ?? '') ? (sort as ListSort) : null,
    view: params.get('view') === 'tours' ? 'tours' : 'timeline',
    tsort: (TOUR_SORTS as readonly string[]).includes(tsort ?? '') ? (tsort as TourSort) : null,
    period: parsePeriod(params.get('period')),
    friends: Array.from(new Set(friends)).slice(0, MAX_FRIENDS),
    shared: params.get('shared') === '1',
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
  if (f.city) p.set('city', f.city);
  if (f.when) p.set('when', String(f.when));
  if (f.cc.length) p.set('cc', f.cc.join(','));
  if (f.fav) p.set('fav', '1');
  if (f.wknd) p.set('wknd', '1');
  if (f.past) p.set('past', '1');
  if (f.sort) p.set('sort', f.sort);
  if (f.view === 'tours') p.set('view', f.view);
  if (f.tsort) p.set('tsort', f.tsort);
  if (f.period !== YEAR) p.set('period', typeof f.period === 'number' ? String(f.period) : f.period.map(concertDayKey).join('_'));
  if (f.friends.length) p.set('friends', f.friends.join(','));
  if (f.shared) p.set('shared', '1');
  return p;
}

const FILTER_PAGES: readonly string[] = ['/', '/calendar', '/map'];
export const hasFilters = (pathname: string): boolean => FILTER_PAGES.includes(pathname);

/** A link to a page: with the filters (`query`, from filtersToParams) when it is one of those that share them. */
export function filterPageHref(href: string, query: string): string {
  return query && hasFilters(href) ? `${href}?${query}` : href;
}

/** A link to a concert in the list's panel, over the list with the filters it had. */
export const concertHref = (id: number, query: string): string => `/?${query ? `${query}&` : ''}concert=${id}`;

/** What the calendar applies of the filters; the rest is as if it weren't chosen. */
export function forCalendar({ q, city, cc, fav, wknd, past, lens }: ConcertFilters): ConcertFilters {
  return { ...DEFAULT_FILTERS, q, city, cc, fav, wknd, past, lens: lens === 'new' ? null : lens };
}

/**
 * What the map applies of the filters. `friendIds` are the user's friends: a link can
 * name others, who are nobody here. Without a friend on the map nothing is shared.
 */
export function forMap(f: ConcertFilters, friendIds: number[], today: number): ConcertFilters {
  const friends = f.friends.filter((id) => friendIds.includes(id));
  return {
    ...forCalendar(f),
    past: false,
    period: livePeriod(f.period, today),
    friends,
    shared: f.shared && friends.length > 0,
  };
}

/**
 * The part of a chosen period that is left: a link's first day can be over, and the
 * map goes a year ahead. A period that is over altogether is the default one.
 */
export function livePeriod(period: Period, today: number): Period {
  if (typeof period === 'number') return period;
  const first = Math.max(period[0], today);
  const last = Math.min(period[1], today + (YEAR - 1) * DAY_SECONDS);
  if (first > last) return YEAR;
  // "The next 30 days", chosen as days.
  const days = first === today && PERIOD_DAYS.find((d) => today + (d - 1) * DAY_SECONDS === last);
  return days || [first, last];
}

/** From the first second of the period to the last one. */
export function periodWindow(period: Period, today: number): { startDate: number; endDate: number } {
  const [first, last] = typeof period === 'number' ? [today, today + (period - 1) * DAY_SECONDS] : period;
  return { startDate: first, endDate: last + DAY_SECONDS - 1 };
}

/**
 * How many of the filters behind the list's "Filters" button narrow the list. The
 * search, the sort and the lens have their own place; "past" adds, it doesn't narrow.
 */
export function activeFilterCount(f: ConcertFilters): number {
  return (f.when ? 1 : 0) + (f.city ? 1 : 0) + f.cc.length + (f.fav ? 1 : 0) + (f.wknd ? 1 : 0);
}

/** The same for the calendar and the map, given what they apply: there the button has the search and the lens too. */
export function pageFilterCount(f: ConcertFilters): number {
  return (
    (f.q.trim() ? 1 : 0) + (f.city ? 1 : 0) + f.cc.length + (f.fav ? 1 : 0) + (f.wknd ? 1 : 0) + (f.lens ? 1 : 0) +
    (f.period !== YEAR ? 1 : 0) + f.friends.length + (f.shared ? 1 : 0)
  );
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

/** Everything that narrows the list off; past concerts, the view, a chosen sort and what is only the map's stay. */
export function clearedFilters(f: ConcertFilters): ConcertFilters {
  return { ...f, q: '', city: '', cc: [], fav: false, wknd: false, lens: null, when: 0 };
}

/** The same on the calendar: what is only the list's stays. */
export function clearedOnCalendar(f: ConcertFilters): ConcertFilters {
  return { ...f, q: '', city: '', cc: [], fav: false, wknd: false, lens: f.lens === 'new' ? f.lens : null };
}

export function clearedOnMap(f: ConcertFilters): ConcertFilters {
  return { ...clearedOnCalendar(f), period: YEAR, friends: [], shared: false };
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

/** Does one of the user's favorite artists play? */
export const hasFavorite = (c: Pick<ListConcert, 'artists'>): boolean => (c.artists ?? []).some((a) => a.artist.favorite);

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
  if (f.city && !inCity(c, f.city)) return false;
  if (skip !== 'when' && f.when && isUpcoming(c, today) && c.dateStart > today + f.when * DAY_SECONDS) return false;
  if (skip !== 'cc' && f.cc.length && !f.cc.includes((c.countryObj?.code ?? '').toLowerCase())) return false;
  if (f.fav && !hasFavorite(c)) return false;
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
 * A chosen country is always there, also without a concert: how else to take it back?
 * So are those in `keep`. `names` has their names then.
 */
export function countryOptions(
  concerts: FilterableConcert[],
  f: ConcertFilters,
  today: number,
  names: Record<string, string> = {},
  keep: string[] = []
): CountryOption[] {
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
  for (const code of [...f.cc, ...keep]) {
    if (!by.has(code)) by.set(code, { code, name: names[code] ?? code.toUpperCase(), count: 0 });
  }
  return Array.from(by.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
