'use client';

import { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { CalendarDays, Flame, List, ListFilter, MapPinOff, Music, Trash2, TriangleAlert } from 'lucide-react';
import { concertDayKey, DAY_SECONDS, parseDayKey } from '@/lib/concertDates';
import {
  clearedOnMap,
  countryOptions,
  forMap,
  livePeriod,
  matchesFilters,
  MAX_FRIENDS,
  pageFilterCount,
  periodWindow,
  withoutHome,
  YEAR,
  type FilterableConcert,
} from '@/lib/concertFilters';
import { followedArtistOptions } from '@/lib/concertList';
import { isSaved, strongestStatus } from '@/lib/concertStatus';
import { useViewerToday } from '@/lib/useViewerToday';
import dynamic from 'next/dynamic';
import { MapConcert, MapFriend, NOT_ON_MAP_ID, TIMELINE_PRESETS } from '@/app/types/map';
import { getUserColor } from '@/app/lib/mapColors';
import SharedFilters from '@/app/components/FilterControls';
import { useConcertUrl } from '@/app/useConcertUrl';
import Sheet, { FilterSheetButtons, SheetButton } from '@/app/components/Sheet';

// Dynamically import client-only components (no SSR)
const ConcertMap = dynamic(() => import('./ConcertMap'), {
  ssr: false,
});

const TimelineSlider = dynamic(() => import('./TimelineSlider'), {
  ssr: false,
});

const ConcertSidebar = dynamic(() => import('./ConcertSidebar'), {
  ssr: false,
});

/** A concert as the filters see it: a friend's mark counts as saved, on the map it is shown like one's own. */
type ShownConcert = MapConcert & FilterableConcert;
const toShown = (c: MapConcert): ShownConcert => ({
  ...c,
  countryObj: c.country,
  status: strongestStatus(c.userInteractions.map((ui) => ui.status)),
});

interface DayInputProps {
  id: string;
  label: string;
  /** Midnight UTC of the day, like all days here (lib/concertDates.ts). */
  day: number;
  min: number;
  max: number;
  onPick: (day: number) => void;
}

/** A date field that keeps what is typed until it is a day in the range: a year is typed digit by digit. */
function DayInput({ id, label, day, min, max, onPick }: DayInputProps) {
  const [typed, setTyped] = useState(concertDayKey(day));
  useEffect(() => setTyped(concertDayKey(day)), [day]);
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
        {label}
      </label>
      <input
        id={id}
        type="date"
        value={typed}
        min={concertDayKey(min)}
        max={concertDayKey(max)}
        onChange={(e) => {
          setTyped(e.target.value);
          const picked = parseDayKey(e.target.value);
          if (picked !== null && picked >= min && picked <= max) onPick(picked);
        }}
        onBlur={() => setTyped(concertDayKey(day))}
        className="w-full px-2 py-1 text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
      />
    </div>
  );
}

interface MapClientProps {
  userId: number;
  /** What "closer to home" means, null without a home city. */
  nearHome: string | null;
  /** The user has marked an artist as a favorite (#15). */
  hasFavorites: boolean;
  /** By lower-case code. */
  countryNames: Record<string, string>;
  /** Today as the server sees it; the browser switches to the viewer's own day. */
  serverToday: number;
}

export default function MapClient({ userId, nearHome, hasFavorites, countryNames, serverToday }: MapClientProps) {
  const [concerts, setConcerts] = useState<ShownConcert[]>([]);
  /** Null until they are loaded. */
  const [friends, setFriends] = useState<MapFriend[] | null>(null);
  /** Codes of every country the map has had concerts in: a shorter period doesn't take its button away. */
  const [seenCountries, setSeenCountries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Sidebar state
  const [isSidebarMinimized, setIsSidebarMinimized] = useState(false);
  const [selectedConcertIds, setSelectedConcertIds] = useState<number[]>([]);
  /** Null until the map has said what it shows. */
  const [visibleConcertIds, setVisibleConcertIds] = useState<number[] | null>(null);
  const [triggerViewportUpdate, setTriggerViewportUpdate] = useState(0);

  // Below 1024 px the filters and the list are sheets over the map, one at a time.
  const [sheet, setSheet] = useState<'filters' | 'list' | null>(null);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);
  const listButtonRef = useRef<HTMLButtonElement>(null);
  const closeSheet = () => setSheet(null);

  // The filters are those of the list and the calendar, with the map's own (lib/concertFilters.ts).
  // Until the friends are known, the ones in the URL are taken for friends; the server checks them.
  const today = useViewerToday(serverToday);
  const { filters: urlFilters, setFilters } = useConcertUrl();
  const filters = useMemo(
    () => forMap(nearHome ? urlFilters : withoutHome(urlFilters), friends?.map((f) => f.id) ?? urlFilters.friends, today),
    [urlFilters, nearHome, friends, today]
  );
  const { startDate, endDate } = periodWindow(filters.period, today);
  const lastDay = today + (YEAR - 1) * DAY_SECONDS;
  const setPeriod = (first: number, last: number) => setFilters({ period: livePeriod([first, last], today) });
  const [showCustomDateRange, setShowCustomDateRange] = useState(typeof filters.period !== 'number');

  // Fetch friends list on mount
  useEffect(() => {
    fetchFriends();
  }, []);

  // Counts "ask again": after a mark, and the Retry button.
  const [asked, setAsked] = useState(0);
  const askAgain = useCallback(() => setAsked((n) => n + 1), []);

  // Fetch concerts when the period or the friends change; the other filters are applied here.
  // Only the latest question's answer counts: the one before it is cancelled, or a slow answer
  // would put its period under the new one's button.
  const friendIds = filters.friends.join(',');
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ startDate: String(startDate), endDate: String(endDate) });
    if (friendIds) params.set('friendIds', friendIds);
    fetchConcerts(params, controller.signal);
    return () => controller.abort();
  }, [startDate, endDate, friendIds, asked]);

  const fetchFriends = async () => {
    try {
      const response = await fetch('/api/map/friends');
      if (!response.ok) throw new Error('Failed to fetch friends');
      const data = await response.json();
      setFriends(data.friends);
    } catch (err) {
      console.error('Error fetching friends:', err);
      setFriends([]);
    }
  };

  const fetchConcerts = async (params: URLSearchParams, signal: AbortSignal) => {
    setLoading(true);
    setError(null);
    
    try {
      const response = await fetch(`/api/map/concerts?${params}`, { signal });
      if (!response.ok) throw new Error('Failed to fetch concerts');
      
      const data = await response.json();
      if (signal.aborted) return;
      setConcerts(data.concerts.map(toShown));
      setSeenCountries((codes) => [...new Set([...codes, ...data.concerts.map((c: MapConcert) => c.country.code.toLowerCase())])]);
    } catch (err) {
      if (signal.aborted) return;
      console.error('Error fetching concerts:', err);
      setError(err instanceof Error ? err.message : 'Failed to load concerts');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  /** "Saved" counts only who marked it, "shared" asks for more than one of the people on the map. */
  const inScope = useMemo(() => {
    const people =
      filters.lens === 'saved'
        ? concerts.map((c) => ({ ...c, userInteractions: c.userInteractions.filter((ui) => isSaved(ui.status)) }))
        : concerts;
    return filters.shared ? people.filter((c) => c.userInteractions.length > 1) : people;
  }, [concerts, filters.lens, filters.shared]);
  const filteredConcerts = useMemo(() => inScope.filter((c) => matchesFilters(c, filters, today)), [inScope, filters, today]);
  const countries = useMemo(() => countryOptions(inScope, filters, today, countryNames, seenCountries), [inScope, filters, today, countryNames, seenCountries]);
  const artistNames = useMemo(() => followedArtistOptions(concerts).map((a) => a.name), [concerts]);

  /** Concerts without a marker: the coordinates of their city aren't known yet. */
  const notOnMap = useMemo(() => filteredConcerts.filter((c) => !c.coordinates), [filteredConcerts]);
  const atMarker = selectedConcertIds.length > 0;
  /** What the list shows of the others: a clicked marker's concerts, or those in the visible area. */
  const listed = useMemo(() => {
    const visible = visibleConcertIds && new Set(visibleConcertIds);
    return filteredConcerts.filter(
      (c) => c.coordinates && (!visible || visible.has(c.id)) && (!atMarker || selectedConcertIds.includes(c.id))
    );
  }, [filteredConcerts, visibleConcertIds, atMarker, selectedConcertIds]);

  const showNotOnMap = () => {
    // On the screen first, whatever hid it; then there is something to go to.
    flushSync(() => {
      setSelectedConcertIds([]);
      setIsSidebarMinimized(false);
      if (!window.matchMedia('(min-width: 1024px)').matches) setSheet('list');
    });
    const heading = document.getElementById(NOT_ON_MAP_ID);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  };

  /** Of the URL's friends those who are no longer the user's give up their place. */
  const pickFriend = (id: number, on: boolean) =>
    setFilters((now) => {
      const others = now.friends.filter((f) => f !== id && friends?.some((friend) => friend.id === f));
      return { friends: on ? [...others, id].slice(0, MAX_FRIENDS) : others };
    });

  const filterCount = pageFilterCount(filters);
  const clearFilters = () => {
    setFilters(clearedOnMap);
    setShowCustomDateRange(false);
  };

  const days = (endDate + 1 - startDate) / DAY_SECONDS;

  // Handle marker click from map (can have multiple concerts at same location)
  const handleMarkerClick = (concertIds: number[]) => {
    setSelectedConcertIds(concertIds);
  };

  // Trigger viewport recalculation when filtered concerts change
  useEffect(() => {
    // When filters change, trigger map to recalculate viewport
    // Skip initial render (when concerts is empty array on mount)
    if (concerts.length > 0 || filteredConcerts.length > 0) {
      setTriggerViewportUpdate(prev => prev + 1);
    }
  }, [filteredConcerts, concerts]);

  return (
    <div className="flex flex-col bg-gray-50 dark:bg-gray-900 h-page">
      {/* Header: below 1024 px the map takes its place, and the bottom bar says where we are */}
      <div className="max-lg:sr-only bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 sm:px-8 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-4xl font-bold text-gray-900 dark:text-white">
              Map
            </h1>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              {loading ? 'Loading...' : `${filteredConcerts.length} concerts found`}
              {filters.lens === 'saved' && ' • Saved only'}
              {filters.lens === 'near' && ' • Closer to home'}
              {filters.fav && ' • Favorite artists'}
              {filters.shared && ' • Shared only'}
              {filters.friends.length > 0 && ` • ${filters.friends.length} friend${filters.friends.length > 1 ? 's' : ''}`}
            </p>
          </div>
          
          {/* Quick Stats */}
          <div className="flex gap-4 text-sm">
            <div className="text-center">
              <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">
                {filteredConcerts.length}
              </div>
              <div className="text-gray-600 dark:text-gray-400">Concerts</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">
                {filters.friends.length}
              </div>
              <div className="text-gray-600 dark:text-gray-400">Friends</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-green-600 dark:text-green-400">
                {days}
              </div>
              <div className="text-gray-600 dark:text-gray-400">Days</div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Sidebar - Filters & Controls */}
        <Sheet
          title="Filters"
          open={sheet === 'filters'}
          onClose={closeSheet}
          below="lg"
          openerRef={filtersButtonRef}
          className="lg:w-80 lg:flex-none lg:overflow-y-auto lg:border-r lg:border-gray-200 lg:bg-white lg:dark:border-gray-700 lg:dark:bg-gray-800"
          footer={
            <FilterSheetButtons onReset={clearFilters} onShow={closeSheet}>
              Show {filteredConcerts.length} {filteredConcerts.length === 1 ? 'concert' : 'concerts'}
            </FilterSheetButtons>
          }
        >
          <div className="lg:p-6 space-y-6">
            {/* Timeline Selector */}
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
                Timeline
              </h2>
              <div className="grid grid-cols-2 gap-2 mb-3">
                {TIMELINE_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    onClick={() => {
                      setFilters({ period: preset.days });
                      setShowCustomDateRange(false);
                    }}
                    className={`px-3 py-2 max-lg:min-h-11 text-sm rounded-lg border transition-colors ${
                      filters.period === preset.days && !showCustomDateRange
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                        : 'border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              
              {/* Custom Date Range Toggle */}
              <button
                onClick={() => setShowCustomDateRange(!showCustomDateRange)}
                aria-expanded={showCustomDateRange}
                className={`flex w-full items-center justify-center gap-2 px-3 py-2 max-lg:min-h-11 text-sm rounded-lg border transition-colors ${
                  showCustomDateRange
                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                    : 'border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'
                }`}
              >
                <CalendarDays aria-hidden="true" className="h-4 w-4 flex-none" />
                Custom Range
              </button>
              
              {/* Custom Date Range Inputs */}
              {showCustomDateRange && (
                <div className="mt-3 p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg space-y-2">
                  <DayInput
                    id="map-start-date"
                    label="Start Date"
                    day={startDate}
                    min={today}
                    max={endDate + 1 - DAY_SECONDS}
                    onPick={(day) => setPeriod(day, endDate + 1 - DAY_SECONDS)}
                  />
                  <DayInput
                    id="map-end-date"
                    label="End Date"
                    day={endDate + 1 - DAY_SECONDS}
                    min={startDate}
                    max={lastDay}
                    onPick={(day) => setPeriod(startDate, day)}
                  />
                  <div className="text-xs text-gray-600 dark:text-gray-400 pt-1">
                    {days} {days === 1 ? 'day' : 'days'} selected
                  </div>
                </div>
              )}
            </div>

            <SharedFilters
              filters={filters}
              onChange={setFilters}
              countries={countries}
              artistNames={artistNames}
              nearHome={nearHome}
              hasFavorites={hasFavorites}
              searchInSheetOnly
            />

            {/* Friends Selector */}
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
                Friends ({filters.friends.length}/{MAX_FRIENDS})
              </h2>
              <div className="space-y-2">
                {/* Current User Legend */}
                <div className="flex items-center gap-2 p-2 rounded-lg bg-gray-50 dark:bg-gray-700/50">
                  <div 
                    className="w-4 h-4 rounded-full border-2 border-white shadow-sm"
                    style={{ 
                      backgroundColor: getUserColor(
                        userId, 
                        userId, 
                        filters.friends
                      )
                    }}
                  />
                  <span className="text-sm font-medium text-gray-900 dark:text-white">
                    You
                  </span>
                </div>

                {/* Friends List */}
                {friends === null ? null : friends.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400 pt-2">
                    No friends yet. Add friends to see their concerts!
                  </p>
                ) : (
                  <>
                  <p className="flex flex-wrap items-center gap-x-3 px-2 text-xs text-gray-600 dark:text-gray-400">
                    On the map:
                    <span className="inline-flex items-center gap-1"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-full bg-gray-500" /> going</span>
                    <span className="inline-flex items-center gap-1"><span aria-hidden="true" className="w-2.5 h-2.5 rounded-full border-[2.5px] border-gray-500 bg-white" /> interested</span>
                  </p>
                  {friends.map((friend) => (
                    <label
                      key={friend.id}
                      className="flex items-center gap-2 p-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={filters.friends.includes(friend.id)}
                        onChange={(e) => pickFriend(friend.id, e.target.checked)}
                        disabled={!filters.friends.includes(friend.id) && filters.friends.length >= MAX_FRIENDS}
                        className="rounded border-gray-300 dark:border-gray-600"
                      />
                      <div 
                        className="w-4 h-4 rounded-full border-2 border-white shadow-sm"
                        style={{ 
                          backgroundColor: getUserColor(
                            friend.id, 
                            userId, 
                            filters.friends
                          )
                        }}
                      />
                      <span className="text-sm text-gray-900 dark:text-white">
                        {friend.username}
                      </span>
                    </label>
                  ))}
                  </>
                )}
                <label 
                  className={`flex items-center gap-2 p-2 rounded-lg ${
                    filters.friends.length > 0 
                      ? 'hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer' 
                      : 'opacity-50 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={filters.shared}
                    onChange={(e) => setFilters({ shared: e.target.checked })}
                    disabled={filters.friends.length === 0}
                    className="rounded border-gray-300 dark:border-gray-600 disabled:opacity-50"
                  />
                  <span className="inline-flex items-center gap-1.5 text-sm text-gray-900 dark:text-white">
                    <Flame aria-hidden="true" className="h-4 w-4 flex-none" />
                    Shared concerts only
                  </span>
                </label>
              </div>
            </div>

            {/* Clear Filters Button */}
            {filterCount > 0 && (
              <button
                onClick={clearFilters}
                className="max-lg:hidden flex w-full items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/30 transition-colors"
              >
                <Trash2 aria-hidden="true" className="h-4 w-4 flex-none" />
                Clear All Filters
              </button>
            )}
          </div>
        </Sheet>

        {/* Map */}
        {/* Leaflet stacks its layers up to z-index 1000: `isolate` keeps them under the app menus */}
        <div className="flex-1 min-w-0 relative isolate">
          {/* Above the messages too: with no concert left, the filters are the way back */}
          <div className="pointer-events-none absolute right-2.5 top-2.5 left-14 z-20 flex flex-wrap justify-end gap-2 *:pointer-events-auto *:shadow-md">
            <SheetButton ref={filtersButtonRef} open={sheet === 'filters'} onOpen={() => setSheet('filters')}>
              <ListFilter aria-hidden="true" className="h-4 w-4 flex-none" />
              Filters{filterCount > 0 && <small className="text-xs">({filterCount})</small>}
            </SheetButton>
            {!error && (
              <SheetButton ref={listButtonRef} open={sheet === 'list'} onOpen={() => setSheet('list')}>
                <List aria-hidden="true" className="h-4 w-4 flex-none" />
                List<small className="text-xs">({listed.length})</small>
              </SheetButton>
            )}
            {notOnMap.length > 0 && !error && (
              <button
                type="button"
                onClick={showNotOnMap}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-amber-600 bg-amber-100 px-3 text-xs font-medium text-amber-900 hover:bg-amber-200 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-200 dark:hover:bg-amber-900"
              >
                <MapPinOff aria-hidden="true" className="h-4 w-4 flex-none" />
                {notOnMap.length} {notOnMap.length === 1 ? 'concert is' : 'concerts are'} not on the map
              </button>
            )}
          </div>
          {error ? (
            <div className="absolute inset-0 flex items-center justify-center z-10">
              <div className="text-center">
                <p role="alert" className="mb-2 flex items-center justify-center gap-2 text-red-600 dark:text-red-400">
                  <TriangleAlert aria-hidden="true" className="h-4 w-4 flex-none" />
                  {error}
                </p>
                <button
                  onClick={askAgain}
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                >
                  Retry
                </button>
              </div>
            </div>
          ) : (
            <>
              {loading && (
                <div className="absolute inset-0 flex items-center justify-center z-10 bg-white/80 dark:bg-gray-900/80">
                  <div className="text-center">
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
                    <p className="text-gray-600 dark:text-gray-400">Loading concerts...</p>
                  </div>
                </div>
              )}
              {!loading && filteredConcerts.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center z-10 bg-gray-100 dark:bg-gray-800">
                  <div className="text-center">
                    <Music aria-hidden="true" className="mx-auto mb-4 h-12 w-12 text-gray-500 dark:text-gray-400" />
                    <p className="text-xl font-semibold text-gray-900 dark:text-white mb-2">
                      No concerts found
                    </p>
                    <p className="text-gray-600 dark:text-gray-400">
                      Try adjusting your filters or date range
                    </p>
                    {filterCount > 0 && (
                      <button
                        type="button"
                        onClick={clearFilters}
                        className="mt-3 min-h-11 font-semibold text-red-700 underline underline-offset-[3px] dark:text-red-400"
                      >
                        Clear filters
                      </button>
                    )}
                  </div>
                </div>
              )}
              <ConcertMap
                key="concert-map-singleton"
                concerts={filteredConcerts}
                currentUserId={userId}
                selectedFriendIds={filters.friends}
                onMarkerClick={handleMarkerClick}
                onViewportChange={setVisibleConcertIds}
                triggerViewportUpdate={triggerViewportUpdate}
              />
              {/* It needs a mouse and room: on a phone the dates are among the filters */}
              <div className="max-lg:hidden">
                <TimelineSlider
                  startDate={startDate}
                  endDate={endDate}
                  minDate={today}
                  maxDate={lastDay + DAY_SECONDS - 1}
                  onChange={(start, end) => {
                    // Dragged to any moment: the whole days nearest to it.
                    const first = Math.round(start / DAY_SECONDS) * DAY_SECONDS;
                    setPeriod(first, Math.max(first, (Math.round((end + 1) / DAY_SECONDS) - 1) * DAY_SECONDS));
                    setShowCustomDateRange(false);
                  }}
                />
              </div>
            </>
          )}
        </div>

        {!error && (
          <ConcertSidebar
            concerts={listed}
            notOnMap={atMarker ? [] : notOnMap}
            atMarker={atMarker}
            currentUserId={userId}
            selectedFriendIds={filters.friends}
            searchQuery={filters.q}
            onSearch={(q) => setFilters({ q })}
            sheetOpen={sheet === 'list'}
            onCloseSheet={closeSheet}
            sheetButtonRef={listButtonRef}
            isMinimized={isSidebarMinimized}
            onToggleMinimize={() => setIsSidebarMinimized(!isSidebarMinimized)}
            onConcertsUpdate={askAgain}
          />
        )}
      </div>
    </div>
  );
}
