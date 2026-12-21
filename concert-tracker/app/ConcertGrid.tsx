'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import Image from 'next/image';
import ConcertDetailSidebar, { type ConcertUserState } from './components/ConcertDetailSidebar';
import { concertDay, isSingleDay, isUpcoming } from '@/lib/concertDates';
import { followedArtistOptions, matchesSearch, sortConcerts, type SortKey } from '@/lib/concertList';
import { useViewerToday } from '@/lib/useViewerToday';

type Concert = {
  id: number;
  eventName: string;
  imageUrl: string | null;
  dateStart: number;
  dateEnd: number;
  createdAt: number;
  venue: string;
  cityMapping: {
    id: number;
    originalCity: string;
    latitude: string | null;
    longitude: string | null;
    cityNormalized: {
      normalizedCity: string;
      country: {
        id: number;
        name: string;
        code: string;
      };
    };
  };
  countryObj?: {
    id: number;
    name: string;
    code: string;
  } | null;
  interested: boolean;
  notes: string | null;
  isPrivate: boolean;
  artistId: number;
  artist: {
    id: number;
    name: string;
    playcount: number;
    followed?: boolean;
  };
  artists?: {
    id: number;
    artistId: number;
    isPrimary: boolean;
    artist: {
      id: number;
      name: string;
      playcount: number;
      followed?: boolean;
    };
  }[];
};

type ConcertGridProps = {
  initialConcerts: Concert[];
  /** Today as the server sees it (midnight UTC); the browser replaces it with the viewer's own day. */
  serverToday: number;
};

const PAST_PAGE_SIZE = 50;

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'date', label: 'Date' },
  { value: 'artist', label: 'Artist name' },
  { value: 'playcount', label: 'Your most played artists' },
  { value: 'recent', label: 'Recently added' },
];

const selectClass =
  'w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700';
const labelClass = 'block text-xs font-semibold text-gray-600 dark:text-gray-300 uppercase mb-1.5';

export default function ConcertGrid({ initialConcerts, serverToday }: ConcertGridProps) {
  const [concerts, setConcerts] = useState<Concert[]>(initialConcerts);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedArtist, setSelectedArtist] = useState<number | null>(null);
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const [showInterestedOnly, setShowInterestedOnly] = useState(false);
  const [showPastEvents, setShowPastEvents] = useState(false);
  const [sortBy, setSortBy] = useState<SortKey>('date');
  const [selectedConcertId, setSelectedConcertId] = useState<number | null>(null);
  const [isFilterCollapsed, setIsFilterCollapsed] = useState(false);
  const today = useViewerToday(serverToday);

  // Past concerts are loaded on demand, a page at a time.
  const [pastConcerts, setPastConcerts] = useState<Concert[]>([]);
  const [pastHasMore, setPastHasMore] = useState(false);
  const [pastLoading, setPastLoading] = useState(false);
  const [pastError, setPastError] = useState<string | null>(null);
  const pastLoadedFor = useRef<number | null>(null);
  // Only the latest past-concert request may touch the list: one started for
  // yesterday's cutoff must not land after the one for today's.
  const pastRequest = useRef(0);

  // The card that opened the panel gets the focus back when the panel closes.
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setConcerts(initialConcerts);
  }, [initialConcerts]);

  const loadPast = useCallback(
    async (offset: number) => {
      const request = ++pastRequest.current;
      setPastLoading(true);
      setPastError(null);
      try {
        const qs = new URLSearchParams({
          before: String(today),
          offset: String(offset),
          limit: String(PAST_PAGE_SIZE),
        });
        const response = await fetch(`/api/concerts/past?${qs}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (request !== pastRequest.current) return;
        setPastConcerts((prev) => (offset === 0 ? data.concerts : [...prev, ...data.concerts]));
        setPastHasMore(Boolean(data.hasMore));
        pastLoadedFor.current = today;
      } catch (err) {
        if (request !== pastRequest.current) return;
        console.error('Failed to load past concerts:', err);
        setPastError("Couldn't load past concerts. Try again.");
      } finally {
        if (request === pastRequest.current) setPastLoading(false);
      }
    },
    [today]
  );

  useEffect(() => {
    if (showPastEvents && pastLoadedFor.current !== today) loadPast(0);
  }, [showPastEvents, today, loadPast]);

  // Filter options from every loaded concert, past pages included.
  const artists = useMemo(() => followedArtistOptions([...concerts, ...pastConcerts]), [concerts, pastConcerts]);
  const countries = useMemo(
    () =>
      Array.from(new Set([...concerts, ...pastConcerts].map((c) => c.countryObj?.name).filter(Boolean) as string[])).sort(),
    [concerts, pastConcerts]
  );

  const applyFilters = useCallback(
    (list: Concert[]) =>
      list.filter((concert) => {
        if (searchQuery && !matchesSearch(concert, searchQuery)) return false;
        if (selectedArtist && !concert.artists?.some((ac) => ac.artistId === selectedArtist)) return false;
        if (selectedCountry && concert.countryObj?.name !== selectedCountry) return false;
        if (showInterestedOnly && !concert.interested) return false;
        return true;
      }),
    [searchQuery, selectedArtist, selectedCountry, showInterestedOnly]
  );

  const upcomingConcerts = useMemo(
    () => sortConcerts(applyFilters(concerts.filter((c) => isUpcoming(c, today))), sortBy),
    [concerts, today, applyFilters, sortBy]
  );

  const visiblePast = useMemo(() => {
    const filtered = applyFilters(pastConcerts);
    // Newest first when sorted by date; any other sort as chosen.
    return sortBy === 'date' ? [...filtered].sort((a, b) => b.dateStart - a.dateStart || b.id - a.id) : sortConcerts(filtered, sortBy);
  }, [pastConcerts, applyFilters, sortBy]);

  const openConcert = (id: number, opener: HTMLElement) => {
    openerRef.current = opener;
    setSelectedConcertId(id);
  };

  const closePanel = useCallback(() => {
    setSelectedConcertId(null);
    const opener = openerRef.current;
    if (opener) requestAnimationFrame(() => opener.focus());
  }, []);

  // A change saved in the panel shows in the list at once.
  const onConcertUpdated = useCallback((state: ConcertUserState) => {
    const merge = (list: Concert[]) =>
      list.map((c) =>
        c.id === state.id ? { ...c, interested: state.interested, notes: state.notes, isPrivate: state.isPrivate } : c
      );
    setConcerts(merge);
    setPastConcerts(merge);
  }, []);

  const clearAll = () => {
    setSearchQuery('');
    setSelectedArtist(null);
    setSelectedCountry(null);
    setShowInterestedOnly(false);
    setShowPastEvents(false);
    setSortBy('date');
  };

  const gridClass = `grid grid-cols-1 gap-6 ${selectedConcertId ? 'md:grid-cols-2' : 'md:grid-cols-2 lg:grid-cols-3'}`;

  return (
    <div className="flex gap-4 transition-all duration-300 relative">
      {/* Left Sidebar - Filters (collapsible on desktop) */}
      {!isFilterCollapsed && (
        <div className="hidden lg:block w-64 flex-shrink-0">
          <section
            aria-labelledby="filters-heading"
            className="sticky bg-white dark:bg-gray-800 rounded-lg shadow-md p-4 space-y-4"
            style={{ top: '64px' }}
          >
            <div className="flex items-center justify-between mb-2">
              <h2 id="filters-heading" className="text-lg font-bold">Filters</h2>
              <button
                onClick={() => setIsFilterCollapsed(true)}
                className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 p-1"
                aria-label="Hide filters"
                aria-expanded="true"
                title="Hide filters"
              >
                <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
                </svg>
              </button>
            </div>

            <div>
              <label htmlFor="concert-search" className={labelClass}>Search</label>
              <input
                id="concert-search"
                type="search"
                placeholder="Band, city, venue…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label htmlFor="filter-artist" className={labelClass}>Artist</label>
              <select
                id="filter-artist"
                value={selectedArtist || ''}
                onChange={(e) => setSelectedArtist(e.target.value ? parseInt(e.target.value) : null)}
                className={selectClass}
              >
                <option value="">All artists</option>
                {artists.map((artist) => (
                  <option key={artist.id} value={artist.id}>{artist.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="filter-country" className={labelClass}>Country</label>
              <select
                id="filter-country"
                value={selectedCountry || ''}
                onChange={(e) => setSelectedCountry(e.target.value || null)}
                className={selectClass}
              >
                <option value="">All countries</option>
                {countries.map((country) => (
                  <option key={country} value={country}>{country}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="sort-by" className={labelClass}>Sort by</label>
              <select
                id="sort-by"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className={selectClass}
              >
                {SORT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showInterestedOnly}
                  onChange={(e) => setShowInterestedOnly(e.target.checked)}
                  className="w-4 h-4"
                />
                <span className="text-sm font-medium">Interested only</span>
              </label>
            </div>

            <div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showPastEvents}
                  onChange={(e) => setShowPastEvents(e.target.checked)}
                  className="w-4 h-4"
                />
                <span className="text-sm font-medium">Show past concerts</span>
              </label>
            </div>

            <div>
              <button
                onClick={clearAll}
                className="w-full px-4 py-2 text-sm bg-gray-200 dark:bg-gray-700 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
              >
                Clear all
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Expand button when filters are collapsed - modern vertical tab design */}
      {isFilterCollapsed && (
        <button
          onClick={() => setIsFilterCollapsed(false)}
          className="hidden lg:flex fixed left-0 flex-col items-center gap-2 bg-white dark:bg-gray-800 rounded-r-lg shadow-lg px-2 py-4 hover:px-3 transition-all duration-200 border-r border-t border-b border-gray-200 dark:border-gray-700 group"
          style={{ top: '80px', zIndex: 50 }}
          aria-expanded="false"
          title="Show filters"
        >
          <svg aria-hidden="true" className="w-5 h-5 text-gray-600 dark:text-gray-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
          </svg>
          <span className="text-xs font-medium text-gray-600 dark:text-gray-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors" style={{ writingMode: 'vertical-rl' }}>
            Filters
          </span>
        </button>
      )}

      {/* Main content area - shifts when sidebar opens */}
      <div className="flex-1 space-y-6" style={{
        marginRight: selectedConcertId ? (typeof window !== 'undefined' && window.innerWidth < 768 ? '0' : (typeof window !== 'undefined' && window.innerWidth < 1024 ? '500px' : '600px')) : '0'
      }}>
        <section aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className="text-xl font-bold mb-4">
            Upcoming <span className="text-gray-500 dark:text-gray-400 font-normal">· {upcomingConcerts.length}</span>
          </h2>
          <div className={gridClass}>
            {upcomingConcerts.length === 0 ? (
              <p className="col-span-full text-center py-12 text-gray-600 dark:text-gray-400">
                No upcoming concerts match your filters.
              </p>
            ) : (
              upcomingConcerts.map((concert) => (
                <ConcertCard key={concert.id} concert={concert} onOpen={openConcert} />
              ))
            )}
          </div>
        </section>

        {showPastEvents && (
          <section aria-labelledby="past-heading" className="mb-8">
            <h2 id="past-heading" className="text-xl font-bold mb-4 text-gray-600 dark:text-gray-400">Past concerts</h2>
            {pastError && <p role="alert" className="mb-4 text-red-600 dark:text-red-400">{pastError}</p>}
            {visiblePast.length > 0 ? (
              <div className={gridClass}>
                {visiblePast.map((concert) => (
                  <ConcertCard key={concert.id} concert={concert} onOpen={openConcert} past />
                ))}
              </div>
            ) : (
              !pastLoading && !pastError && (
                <p className="text-center py-12 text-gray-600 dark:text-gray-400">
                  {pastConcerts.length === 0 ? 'No past concerts yet.' : 'No loaded past concerts match your filters.'}
                </p>
              )
            )}
            <div className="mt-6 text-center" aria-live="polite">
              {pastLoading ? (
                <span className="text-gray-600 dark:text-gray-400">Loading past concerts…</span>
              ) : pastHasMore ? (
                <button
                  onClick={() => loadPast(pastConcerts.length)}
                  className="px-4 py-2 text-sm bg-gray-200 dark:bg-gray-700 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
                >
                  Load older concerts
                </button>
              ) : null}
            </div>
          </section>
        )}
      </div>

      {/* Concert Detail Sidebar */}
      <ConcertDetailSidebar
        concertId={selectedConcertId}
        onClose={closePanel}
        onUpdated={onConcertUpdated}
      />
    </div>
  );
}

function ConcertCard({
  concert,
  onOpen,
  past = false,
}: {
  concert: Concert;
  onOpen: (id: number, opener: HTMLElement) => void;
  past?: boolean;
}) {
  const startDate = concertDay(concert.dateStart);
  const endDate = concertDay(concert.dateEnd);
  const followed = concert.artists?.filter((ac) => ac.artist.followed) ?? [];

  return (
    // The title button stretches over the whole card (after:inset-0), so the
    // card is one keyboard stop and one click target.
    <article className="bg-white dark:bg-gray-800 rounded-lg shadow-md overflow-hidden hover:shadow-lg transition-shadow relative focus-within:ring-2 focus-within:ring-blue-600 focus-within:ring-offset-2 dark:focus-within:ring-offset-gray-900">
      {concert.interested && (
        <div className="absolute top-2 right-2 z-10 bg-amber-100 text-amber-900 ring-1 ring-amber-500 px-2 py-1 rounded-full text-xs font-bold">
          <span aria-hidden="true">★</span> Interested
        </div>
      )}
      {concert.imageUrl && (
        <div className={`w-full h-48 relative ${past ? 'grayscale' : ''}`}>
          <Image
            src={concert.imageUrl}
            alt=""
            fill
            className="object-cover"
            sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          />
        </div>
      )}
      <div className="p-6">
        <h3 className="text-lg font-bold mb-3 line-clamp-2">
          <button
            type="button"
            onClick={(e) => onOpen(concert.id, e.currentTarget)}
            className="text-left after:absolute after:inset-0 after:content-[''] focus:outline-none"
          >
            {concert.eventName}
          </button>
        </h3>
        <div className="text-sm text-gray-600 dark:text-gray-400 space-y-2">
          <p className="flex items-start gap-2">
            <span className="text-base" aria-hidden="true">📅</span>
            <span>
              {format(startDate, 'MMM dd, yyyy')}
              {!isSingleDay(concert) && ` – ${format(endDate, 'MMM dd, yyyy')}`}
            </span>
          </p>
          <p className="flex items-start gap-2">
            <span className="text-base" aria-hidden="true">📍</span>
            <span>{concert.venue}, {concert.cityMapping.originalCity}, {concert.countryObj?.name}</span>
          </p>
          {followed.length > 0 && (
            <div className="pt-2 border-t border-gray-200 dark:border-gray-700">
              <p className="text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">Your artists:</p>
              <ul className="flex flex-wrap gap-1">
                {followed.map((ac) => (
                  <li
                    key={ac.id}
                    className={`text-xs px-2 py-0.5 rounded-full ${
                      ac.isPrimary
                        ? 'bg-blue-700 text-white'
                        : 'bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200'
                    }`}
                  >
                    {ac.artist.name}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
