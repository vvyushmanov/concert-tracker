'use client';

/**
 * The filters that Concerts, Calendar and Map share (#13, lib/concertFilters.ts), as controls.
 * The concerts page puts the search and the countries into its own bar; the calendar and the map
 * have all of them (SharedFilters) in the column beside them, or in its sheet on a narrow screen.
 */

import { useId } from 'react';
import Link from 'next/link';
import { Heart, MapPin, Search } from 'lucide-react';
import { useSearchText, type FilterChange } from '@/app/useConcertUrl';
import type { ConcertFilters, CountryOption, UrlLens } from '@/lib/concertFilters';

const chipBase =
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const chipOff = 'bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-600 hover:border-gray-500 dark:hover:border-gray-400';
const chipOn = 'bg-gray-900 text-white border-gray-900 dark:bg-gray-100 dark:text-gray-900 dark:border-gray-100';
/** As tall as a finger needs, below the width where the page has room (and a mouse). */
const TALL = { md: 'min-h-11 md:min-h-9', lg: 'min-h-11 lg:min-h-8' };
export const chip = (on: boolean, below: keyof typeof TALL = 'md') => `${chipBase} ${TALL[below]} ${on ? chipOn : chipOff}`;

interface SearchBoxProps {
  q: string;
  onSearch: (q: string) => void;
  /** Names for the suggestions: the user's artists on the list. */
  artistNames: string[];
  className?: string;
}

export function SearchBox({ q, onSearch, artistNames, className = '' }: SearchBoxProps) {
  const listId = useId();
  const [typed, setTyped] = useSearchText(q, onSearch);
  return (
    <>
      <label className={`flex items-center gap-2 min-h-11 px-3 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 focus-within:border-red-700 dark:focus-within:border-red-400 ${className}`}>
        <Search aria-hidden="true" className="h-5 w-5 flex-none text-gray-500" />
        <span className="sr-only">Search</span>
        <input
          type="search"
          list={listId}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="Artist, city, venue…"
          autoComplete="off"
          className="w-full bg-transparent border-0 outline-none py-2.5 text-base"
        />
      </label>
      <datalist id={listId}>
        {artistNames.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </>
  );
}

/** The one city chosen, by a link in a concert (#191): a tap takes it off. Nothing without one. */
export function CityChip({ city, onChange, below }: { city: string; onChange: (change: FilterChange) => void; below?: keyof typeof TALL }) {
  if (!city) return null;
  return (
    <button type="button" aria-pressed onClick={() => onChange({ city: '' })} className={chip(true, below)}>
      <MapPin aria-hidden="true" className="h-4 w-4 flex-none" />
      {city}
    </button>
  );
}

interface CountryChipsProps {
  chosen: string[];
  countries: CountryOption[];
  onChange: (change: FilterChange) => void;
  below?: keyof typeof TALL;
}

export function CountryChips({ chosen, countries, onChange, below }: CountryChipsProps) {
  return countries.map(({ code, name, count }) => {
    const on = chosen.includes(code);
    return (
      <button
        key={code}
        type="button"
        aria-pressed={on}
        onClick={() => onChange(({ cc }) => ({ cc: cc.includes(code) ? cc.filter((c) => c !== code) : [...cc, code] }))}
        className={chip(on, below)}
      >
        {name}
        <small className={`text-xs ${on ? 'opacity-75' : 'text-gray-600 dark:text-gray-400'}`}>{count}</small>
      </button>
    );
  });
}

interface FavoriteChipProps {
  on: boolean;
  /** Without a favorite there is nothing to filter by: the chip leads to where they are chosen. */
  hasFavorites: boolean;
  onChange: (change: FilterChange) => void;
  below?: keyof typeof TALL;
}

export function FavoriteChip({ on, hasFavorites, onChange, below }: FavoriteChipProps) {
  const heart = <Heart aria-hidden="true" className={`h-4 w-4 flex-none ${on ? 'fill-current' : ''}`} />;
  if (!on && !hasFavorites) {
    return (
      <Link href="/artists?show=favorites" className={`${chip(false, below)} border-dashed`}>
        {heart}
        Choose favorite artists
      </Link>
    );
  }
  return (
    <button type="button" aria-pressed={on} onClick={() => onChange((now) => ({ fav: !now.fav }))} className={chip(on, below)}>
      {heart}
      Favorite artists
    </button>
  );
}

interface SharedFiltersProps {
  /** What the page applies: forCalendar() or forMap(). */
  filters: ConcertFilters;
  onChange: (change: FilterChange) => void;
  countries: CountryOption[];
  artistNames: string[];
  /** "within 2,300 km of Lisbon"; null without a home city, and there is nothing to be close to. */
  nearHome: string | null;
  /** The user has marked an artist as a favorite. */
  hasFavorites: boolean;
  /** The page has another search box on a wide screen. */
  searchInSheetOnly?: boolean;
}

export default function SharedFilters({ filters, onChange, countries, artistNames, nearHome, hasFavorites, searchInSheetOnly }: SharedFiltersProps) {
  const lenses: { key: UrlLens; label: string; title: string }[] = [
    { key: 'saved', label: 'Saved', title: 'interested or going' },
    ...(nearHome ? [{ key: 'near' as const, label: 'Closer to home', title: nearHome }] : []),
  ];
  const heading = 'mb-2 block text-sm font-semibold text-gray-900 dark:text-white';
  return (
    <>
      <SearchBox q={filters.q} onSearch={(q) => onChange({ q })} artistNames={artistNames} className={searchInSheetOnly ? 'lg:hidden' : 'lg:[&_input]:text-sm'} />

      <div role="group" aria-label="Show">
        <span aria-hidden="true" className={heading}>Show</span>
        <div className="flex flex-wrap gap-1.5">
          {lenses.map(({ key, label, title }) => (
            <button
              key={key}
              type="button"
              aria-pressed={filters.lens === key}
              title={title}
              onClick={() => onChange((now) => ({ lens: now.lens === key ? null : key }))}
              className={chip(filters.lens === key, 'lg')}
            >
              {label}
            </button>
          ))}
          <FavoriteChip on={filters.fav} hasFavorites={hasFavorites} onChange={onChange} below="lg" />
          <button type="button" aria-pressed={filters.wknd} onClick={() => onChange((now) => ({ wknd: !now.wknd }))} className={chip(filters.wknd, 'lg')}>
            Fri–Sun only
          </button>
        </div>
      </div>

      {countries.length > 1 || filters.cc.length > 0 || filters.city ? (
        <div role="group" aria-label="Countries">
          <span aria-hidden="true" className={heading}>Countries</span>
          <div className="flex flex-wrap gap-1.5">
            <CityChip city={filters.city} onChange={onChange} below="lg" />
            <CountryChips chosen={filters.cc} countries={countries} onChange={onChange} below="lg" />
          </div>
        </div>
      ) : null}
    </>
  );
}
