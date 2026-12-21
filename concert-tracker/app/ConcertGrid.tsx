'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConcertDetailSidebar, { type ConcertUserState } from './components/ConcertDetailSidebar';
import ConcertRow from './ConcertRow';
import rowStyles from './ConcertRow.module.css';
import { isUpcoming } from '@/lib/concertDates';
import { followedArtistOptions, matchesSearch, sortConcerts, type SortKey } from '@/lib/concertList';
import { groupByMonth } from '@/lib/concertRow';
import { useViewerToday } from '@/lib/useViewerToday';

type Concert = {
  id: number;
  eventName: string;
  eventUrl: string;
  imageUrl: string | null;
  dateStart: number;
  dateEnd: number;
  createdAt: number;
  venue: string;
  /** JSON arrays as text, as stored. */
  performers: string;
  ticketLinks: string;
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

  // The star of each concert, from the row and from the panel alike: what
  // the server has (confirmed) and what the user asked for last (wanted).
  // One request at a time per concert, until the two agree, so the last
  // click is what ends up saved. An entry lives only while saving.
  const starSync = useRef(new Map<number, { confirmed: boolean; wanted: boolean }>());
  // When a concert's star last changed (a click, or a save finishing): state
  // read before that is old.
  const starClickedAt = useRef(new Map<number, number>());
  const [starError, setStarError] = useState<string | null>(null);

  const setInterestedLocal = useCallback((id: number, value: boolean) => {
    const merge = (list: Concert[]) => list.map((c) => (c.id === id ? { ...c, interested: value } : c));
    setConcerts(merge);
    setPastConcerts(merge);
  }, []);

  // State from the panel: loaded from the server, or notes and privacy saved
  // there. Its star counts only if it was read after the last star click and
  // no star save is running.
  const onConcertUpdated = useCallback((state: ConcertUserState) => {
    const keepStar =
      starSync.current.has(state.id) || (starClickedAt.current.get(state.id) ?? -Infinity) >= state.readAt;
    const merge = (list: Concert[]) =>
      list.map((c) =>
        c.id === state.id
          ? { ...c, interested: keepStar ? c.interested : state.interested, notes: state.notes, isPrivate: state.isPrivate }
          : c
      );
    setConcerts(merge);
    setPastConcerts(merge);
  }, []);

  const toggleInterested = useCallback(
    (concert: { id: number; interested: boolean }) => {
      const id = concert.id;
      starClickedAt.current.set(id, performance.now());
      setStarError(null);
      setInterestedLocal(id, !concert.interested);
      const running = starSync.current.get(id);
      if (running) {
        running.wanted = !concert.interested;
        return;
      }
      const s = { confirmed: concert.interested, wanted: !concert.interested };
      starSync.current.set(id, s);
      (async () => {
        try {
          while (s.wanted !== s.confirmed) {
            const value = s.wanted;
            const response = await fetch(`/api/concerts/${id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ interested: value }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            s.confirmed = value;
          }
        } catch (err) {
          console.error('Failed to save:', err);
          s.wanted = s.confirmed;
          setInterestedLocal(id, s.confirmed);
          setStarError("Couldn't save the star. Try again.");
        } finally {
          starSync.current.delete(id);
          starClickedAt.current.set(id, performance.now());
        }
      })();
    },
    [setInterestedLocal]
  );

  const selectedInterested = useMemo(
    () => [...concerts, ...pastConcerts].find((c) => c.id === selectedConcertId)?.interested,
    [concerts, pastConcerts, selectedConcertId]
  );

  const renderRows = (list: Concert[], past: boolean, idPrefix: string) => {
    const row = (concert: Concert, underMonth: boolean) => (
      <ConcertRow
        key={concert.id}
        concert={concert}
        query={searchQuery}
        underMonth={underMonth}
        selected={concert.id === selectedConcertId}
        past={past}
        onOpen={openConcert}
        onToggleInterested={toggleInterested}
      />
    );
    if (sortBy !== 'date') return <div className={rowStyles.list}>{list.map((c) => row(c, false))}</div>;
    return (
      <div className={rowStyles.list}>
        {groupByMonth(list).map((month) => (
          <Fragment key={month.key}>
            <h3
              id={`${idPrefix}-${month.key}`}
              className="sticky top-12 z-10 flex items-baseline justify-between gap-4 bg-gray-50 dark:bg-gray-900 pt-4 pb-1.5 border-b-2 border-gray-900 dark:border-gray-200"
            >
              <span className="text-xl font-bold">{month.label}</span>
              <span className="text-sm font-normal text-gray-600 dark:text-gray-400">
                {month.items.length} {month.items.length === 1 ? 'concert' : 'concerts'}
              </span>
            </h3>
            {month.items.map((c) => row(c, true))}
          </Fragment>
        ))}
      </div>
    );
  };

  const clearAll = () => {
    setSearchQuery('');
    setSelectedArtist(null);
    setSelectedCountry(null);
    setShowInterestedOnly(false);
    setShowPastEvents(false);
    setSortBy('date');
  };

  // While the concert panel is open, the filters give the list their room
  // on screens narrower than 2xl.
  // Full class names: Tailwind finds only literal ones.
  const filtersFit = selectedConcertId ? '2xl:block' : 'lg:block';
  const filtersTabFit = selectedConcertId ? '2xl:flex' : 'lg:flex';

  return (
    <div className="flex gap-4 transition-all duration-300 relative">
      {/* Left Sidebar - Filters (collapsible on desktop) */}
      {!isFilterCollapsed && (
        <div className={`hidden w-64 flex-shrink-0 ${filtersFit}`}>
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
          className={`hidden ${filtersTabFit} fixed left-0 flex-col items-center gap-2 bg-white dark:bg-gray-800 rounded-r-lg shadow-lg px-2 py-4 hover:px-3 transition-all duration-200 border-r border-t border-b border-gray-200 dark:border-gray-700 group`}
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
          <h2 id="upcoming-heading" className="text-xl font-bold mb-1">
            Upcoming <span className="text-gray-500 dark:text-gray-400 font-normal">· {upcomingConcerts.length}</span>
          </h2>
          {starError && <p role="alert" className="mb-2 text-red-600 dark:text-red-400">{starError}</p>}
          {upcomingConcerts.length === 0 ? (
            <p className="text-center py-12 text-gray-600 dark:text-gray-400">
              No upcoming concerts match your filters.
            </p>
          ) : (
            renderRows(upcomingConcerts, false, 'upcoming')
          )}
        </section>

        {showPastEvents && (
          <section aria-labelledby="past-heading" className="mb-8">
            <h2 id="past-heading" className="text-xl font-bold mb-4 text-gray-600 dark:text-gray-400">Past concerts</h2>
            {pastError && <p role="alert" className="mb-4 text-red-600 dark:text-red-400">{pastError}</p>}
            {visiblePast.length > 0 ? (
              renderRows(visiblePast, true, 'past')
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
        interested={selectedInterested}
        onToggleInterested={toggleInterested}
        starError={starError}
      />
    </div>
  );
}
