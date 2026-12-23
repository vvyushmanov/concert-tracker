'use client';

/**
 * The concerts page's filter bar (#13), as in the UX-review prototype: a
 * sticky row under the top bar with the search and the filter chips. On a
 * phone the chips move into a bottom sheet behind a "Filters" button. Under
 * the bar, a status line names each active filter, with a way to remove it.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MapPin } from 'lucide-react';
import { chip, CityChip, CountryChips, FavoriteChip, SearchBox } from './components/FilterControls';
import Sheet, { FilterSheetButtons } from './components/Sheet';
import { lensText, type LensContext } from './ConcertLenses';
import type { FilterChange } from './useConcertUrl';
import {
  activeFilterCount,
  activeLens,
  clearedFilters,
  defaultSort,
  sortOf,
  tourSortOf,
  type ConcertFilters,
  type CountryOption,
  type ListSort,
  type WhenDays,
} from '@/lib/concertFilters';
import type { TourSort } from '@/lib/tours';

const WHEN_LABELS: [WhenDays, string][] = [
  [0, 'Any time'],
  [30, '30 days'],
  [90, '3 months'],
  [180, '6 months'],
];

const SORT_LABELS: [ListSort, string][] = [
  ['date', 'Date'],
  ['playcount', 'Most listened'],
  ['recent', 'Recently added'],
];
/** Offered only with a home city. */
const DISTANCE_SORT = (city: string): ['distance', string] => ['distance', `Closest to ${city}`];
const TOUR_SORT_LABELS: [TourSort, string][] = [
  ['playcount', 'Most listened'],
  ['date', 'Soonest'],
  ['dates', 'Most dates'],
];
/** Said in the status line: on a phone the order is behind "Filters". */
const TOUR_SORT_NOTES: Record<TourSort, string> = {
  playcount: 'most listened first',
  date: 'soonest first',
  dates: 'most dates first',
  distance: 'closest first',
};

const groupLabel = 'text-[13px] text-gray-600 dark:text-gray-400 mr-0.5 max-md:w-full max-md:font-semibold max-md:text-gray-900 max-md:dark:text-gray-100 max-md:text-sm';
const linkButton = 'px-1 py-1.5 font-semibold text-red-700 dark:text-red-400 underline underline-offset-[3px]';

function Icon({ d, className = 'w-4 h-4' }: { d: string; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`${className} flex-none`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}
const X = 'M6 6l12 12M18 6 6 18';

interface ConcertFilterBarProps {
  filters: ConcertFilters;
  onChange: (change: FilterChange) => void;
  countries: CountryOption[];
  /** Names for the search box's suggestions: the user's artists on the list. */
  artistNames: string[];
  /** Upcoming concerts that pass the filters, and all upcoming concerts. */
  shown: number;
  total: number;
  /** In the Tours view: tours with a concert that passes, and all tours. */
  tours: { shown: number; total: number } | null;
  /** The user has marked an artist as a favorite. */
  hasFavorites: boolean;
  /** Past concerts can be shown below the others. */
  canShowPast: boolean;
  /** The user's home city; null hides what needs a distance. */
  homeCity: string | null;
  lensContext: LensContext;
  /** What the lens on offers besides its concerts ("Mark all as seen"). */
  lensAction?: ReactNode;
  /** What the lens left, in place of "of 39 concerts" and the text on its card. */
  lensDetail?: ReactNode;
  /** What just happened, in the same line. */
  notice?: string | null;
}

export default function ConcertFilterBar({ filters, onChange, countries, artistNames, shown, total, tours, hasFavorites, canShowPast, homeCity, lensContext, lensAction, lensDetail, notice }: ConcertFilterBarProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);

  // The month headers stick right under the bar: publish its height.
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const set = () => document.documentElement.style.setProperty('--concert-bar-h', `${bar.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);

  const closeSheet = () => setSheetOpen(false);

  const lens = activeLens(filters);
  const count = activeFilterCount(filters);
  const clearAll = () => onChange(clearedFilters);

  // What the status line lists, each with its own remove button.
  const active: { key: string; label: string; icon?: ReactNode; name?: string; remove: () => void }[] = [];
  if (filters.q.trim()) active.push({ key: 'q', label: `“${filters.q.trim()}”`, remove: () => onChange({ q: '' }) });
  // Luxembourg is a city and a country: the pin and the name for a screen reader tell them apart.
  if (filters.city) {
    const pin = <MapPin aria-hidden="true" className="h-4 w-4 flex-none" />;
    active.push({ key: 'city', label: filters.city, icon: pin, name: `city ${filters.city}`, remove: () => onChange({ city: '' }) });
  }
  // "Coming up" is these 30 days: its card turns it off.
  if (filters.when && lens !== 'soon') active.push({ key: 'when', label: `next ${filters.when} days`, remove: () => onChange({ when: 0 }) });
  for (const code of filters.cc) {
    const name = countries.find((c) => c.code === code)?.name ?? code.toUpperCase();
    active.push({ key: `cc:${code}`, label: name, remove: () => onChange(({ cc }) => ({ cc: cc.filter((c) => c !== code) })) });
  }
  if (filters.fav) active.push({ key: 'fav', label: 'Favorite artists', remove: () => onChange({ fav: false }) });
  if (filters.wknd) active.push({ key: 'wknd', label: 'Fri–Sun', remove: () => onChange({ wknd: false }) });

  const narrowed = active.length > 0 || lens !== null;

  return (
    <>
      <div
        ref={barRef}
        // Open, the sheet (inside this sticky bar) must cover the app's top bar and menu.
        className={`sticky top-12 ${sheetOpen ? 'max-md:z-[60] z-20' : 'z-20'} -mx-4 sm:-mx-8 px-4 sm:px-8 py-2.5 bg-gray-50 dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 flex flex-wrap items-center gap-x-2.5 gap-y-2`}
      >
        <SearchBox q={filters.q} onSearch={(q) => onChange({ q })} artistNames={artistNames} className="flex-1 basis-0 md:basis-[260px]" />

        <button
          ref={filtersButtonRef}
          type="button"
          onClick={() => setSheetOpen(true)}
          aria-expanded={sheetOpen}
          className={`${chip(false)} md:hidden`}
        >
          <Icon d="M4 6h16M7 12h10M10 18h4" />
          Filters{count > 0 && <small className="text-xs">({count})</small>}
        </button>

        <Sheet
          title="Filters"
          open={sheetOpen}
          onClose={closeSheet}
          below="md"
          openerRef={filtersButtonRef}
          className="md:contents"
          footer={
            <FilterSheetButtons onReset={clearAll} onShow={closeSheet}>
              Show {shown} {shown === 1 ? 'concert' : 'concerts'}
            </FilterSheetButtons>
          }
        >
          <div role="group" aria-label="When" className="flex flex-wrap items-center gap-1.5">
            <span className={groupLabel} aria-hidden="true">When</span>
            {WHEN_LABELS.map(([days, label]) => (
              <button key={days} type="button" aria-pressed={filters.when === days} onClick={() => onChange({ when: days })} className={chip(filters.when === days)}>
                {label}
              </button>
            ))}
          </div>

          {/* Wide screens: search and When on the first line, the rest on the second (as in the prototype). */}
          <div aria-hidden="true" className="hidden md:block basis-full h-0" />

          {(countries.length > 1 || filters.city) && (
            <div role="group" aria-label="Countries" className="flex flex-wrap items-center gap-1.5">
              <span className={groupLabel} aria-hidden="true">Countries</span>
              <CityChip city={filters.city} onChange={onChange} />
              <CountryChips chosen={filters.cc} countries={countries} onChange={onChange} />
            </div>
          )}

          <div role="group" aria-label="Show" className="flex flex-wrap items-center gap-1.5">
            <span className={groupLabel} aria-hidden="true">Show</span>
            <FavoriteChip on={filters.fav} hasFavorites={hasFavorites} onChange={onChange} />
            <button type="button" aria-pressed={filters.wknd} onClick={() => onChange({ wknd: !filters.wknd })} className={chip(filters.wknd)}>
              Fri–Sun only
            </button>
            {canShowPast && (
              <button type="button" aria-pressed={filters.past} onClick={() => onChange({ past: !filters.past })} className={chip(filters.past)}>
                Past concerts
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label htmlFor="concert-sort" className={groupLabel}>Sort</label>
            <select
              id="concert-sort"
              value={tours ? tourSortOf(filters) : sortOf(filters)}
              onChange={(e) => {
                const value = e.target.value;
                // The default order is no choice: the URL stays clean, and a lens can bring its own.
                onChange((now) =>
                  tours
                    ? { tsort: value === tourSortOf({ ...now, tsort: null }) ? null : (value as TourSort) }
                    : { sort: value === defaultSort(now) ? null : (value as ListSort) }
                );
              }}
              className={`${chip(false)} pr-2`}
            >
              {[...(tours ? TOUR_SORT_LABELS : SORT_LABELS), ...(homeCity ? [DISTANCE_SORT(homeCity)] : [])].map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </div>
        </Sheet>
      </div>

      {(narrowed || notice || tours) && (
        <div className="flex flex-wrap items-center gap-2 pt-2 text-sm text-gray-600 dark:text-gray-400" aria-live="polite">
          {notice && <span className="font-semibold text-gray-900 dark:text-gray-100">{notice}</span>}
          {(tours || narrowed) && (
            <span>
              {tours && (
                <>
                  <b className="text-gray-900 dark:text-gray-100">{tours.shown}</b> {tours.shown < tours.total && `of ${tours.total} `}
                  {tours.total === 1 ? 'tour or event' : 'tours and events'}
                  {narrowed && ' · '}
                </>
              )}
              {narrowed && (
                <>
                  <b className={tours ? 'font-normal' : 'text-gray-900 dark:text-gray-100'}>{shown}</b>{' '}
                  {lensDetail ?? (
                    <>
                      {tours ? (shown === 1 ? 'concert' : 'concerts') : `of ${total} concerts`}
                      {lens && ` · ${lensText(lens, lensContext)}`}
                    </>
                  )}
                </>
              )}
              {tours ? `, ${TOUR_SORT_NOTES[tourSortOf(filters)]}` : lens === 'near' && sortOf(filters) === 'distance' && ', closest first'}
            </span>
          )}
          {active.map((a) => (
            <button key={a.key} type="button" onClick={a.remove} aria-label={`Remove filter ${a.name ?? a.label}`} className={chip(false)}>
              {a.icon}
              {a.label}
              <Icon d={X} className="w-3.5 h-3.5" />
            </button>
          ))}
          {active.length > 0 && (
            <button type="button" onClick={clearAll} className={linkButton}>
              Clear all
            </button>
          )}
          {lensAction && <span className="ml-auto">{lensAction}</span>}
        </div>
      )}
    </>
  );
}
