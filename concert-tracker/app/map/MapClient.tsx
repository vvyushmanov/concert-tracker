'use client';

import { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { flushSync } from 'react-dom';
import { CalendarDays, Flame, List, ListFilter, MapPinOff, Music, Trash2, TriangleAlert } from 'lucide-react';
import { DAY_SECONDS, viewerToday } from '@/lib/concertDates';
import dynamic from 'next/dynamic';
import { MapFilters, MapConcert, MapFriend, NOT_ON_MAP_ID, TIMELINE_PRESETS } from '@/app/types/map';
import { getUserColor } from '@/app/lib/mapColors';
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

/**
 * Helper functions for date conversion
 * HTML5 date inputs require YYYY-MM-DD format and work with local dates (not UTC)
 */

// Convert Unix timestamp to YYYY-MM-DD string for date input
const unixToDateString = (unixTimestamp: number): string => {
  try {
    const date = new Date(unixTimestamp * 1000);
    if (isNaN(date.getTime())) return '';
    
    // Map dates are days in the concert encoding (midnight UTC, see
    // lib/concertDates.ts): read the UTC components.
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    
    return `${year}-${month}-${day}`;
  } catch {
    return '';
  }
};

// Convert YYYY-MM-DD string to Unix timestamp
const dateStringToUnix = (dateString: string, endOfDay: boolean = false): number | null => {
  // Empty string is valid for date inputs - means no value selected
  if (!dateString || dateString.trim() === '') return null;
  
  try {
    // Parse the date string as local date (YYYY-MM-DD)
    const [year, month, day] = dateString.split('-').map(Number);
    
    // Validate parsed values
    if (!year || !month || !day) return null;
    if (year < 1900 || year > 2100) return null; // Reasonable year range
    if (month < 1 || month > 12) return null;
    if (day < 1 || day > 31) return null;
    
    // The picked day in the concert encoding: midnight UTC of that date.
    const date = new Date(Date.UTC(year, month - 1, day));
    
    // Verify the date is valid (handles invalid dates like Feb 30)
    if (isNaN(date.getTime())) return null;
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return null;
    }
    
    const seconds = date.getTime() / 1000;
    return endOfDay ? seconds + DAY_SECONDS - 1 : seconds;
  } catch {
    return null;
  }
};

/** What the page opens with, and what clearing the filters goes back to: a year from today. */
const DEFAULT_PRESET = 'Next Year';
const defaultFilters = (): MapFilters => ({
  startDate: viewerToday(),
  endDate: viewerToday() + 365 * DAY_SECONDS - 1, // matches the timeline's end
  friendIds: [],
  artistIds: [],
  countryIds: [],
  savedOnly: false,
  sharedOnly: false,
});

export default function MapClient({ userId }: { userId: number }) {
  const [concerts, setConcerts] = useState<MapConcert[]>([]);
  const [friends, setFriends] = useState<MapFriend[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<string>(DEFAULT_PRESET);
  const [showCustomDateRange, setShowCustomDateRange] = useState(false);
  
  // Sidebar state
  const [isSidebarMinimized, setIsSidebarMinimized] = useState(false);
  const [selectedConcertIds, setSelectedConcertIds] = useState<number[]>([]);
  /** Null until the map has said what it shows. */
  const [visibleConcertIds, setVisibleConcertIds] = useState<number[] | null>(null);
  const [triggerViewportUpdate, setTriggerViewportUpdate] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');

  // Below 1024 px the filters and the list are sheets over the map, one at a time.
  const [sheet, setSheet] = useState<'filters' | 'list' | null>(null);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);
  const listButtonRef = useRef<HTMLButtonElement>(null);
  const closeSheet = () => setSheet(null);

  // Filter state
  const [filters, setFilters] = useState<MapFilters>(defaultFilters);

  // Fetch friends list on mount
  useEffect(() => {
    fetchFriends();
  }, []);

  // Counts "ask again": after a mark, and the Retry button.
  const [asked, setAsked] = useState(0);
  const askAgain = useCallback(() => setAsked((n) => n + 1), []);

  // Fetch concerts when filters change. Only the latest question's answer counts: the one
  // before it is cancelled, or a slow answer would put its period under the new one's button.
  useEffect(() => {
    const controller = new AbortController();
    fetchConcerts(filters, controller.signal);
    return () => controller.abort();
  }, [filters, asked]);

  const fetchFriends = async () => {
    try {
      const response = await fetch('/api/map/friends');
      if (!response.ok) throw new Error('Failed to fetch friends');
      const data = await response.json();
      setFriends(data.friends);
    } catch (err) {
      console.error('Error fetching friends:', err);
    }
  };

  const fetchConcerts = async (filters: MapFilters, signal: AbortSignal) => {
    setLoading(true);
    setError(null);
    
    try {
      const params = new URLSearchParams({
        startDate: filters.startDate.toString(),
        endDate: filters.endDate.toString(),
        savedOnly: filters.savedOnly.toString(),
      });

      if (filters.friendIds.length > 0) {
        params.append('friendIds', filters.friendIds.join(','));
      }
      if (filters.artistIds.length > 0) {
        params.append('artistIds', filters.artistIds.join(','));
      }
      if (filters.countryIds.length > 0) {
        params.append('countryIds', filters.countryIds.join(','));
      }

      const response = await fetch(`/api/map/concerts?${params}`, { signal });
      if (!response.ok) throw new Error('Failed to fetch concerts');
      
      const data = await response.json();
      if (signal.aborted) return;
      setConcerts(data.concerts);
    } catch (err) {
      if (signal.aborted) return;
      console.error('Error fetching concerts:', err);
      setError(err instanceof Error ? err.message : 'Failed to load concerts');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  // Filter concerts client-side for sharedOnly
  const filteredConcerts = useMemo(() => {
    if (!filters.sharedOnly) {
      return concerts;
    }
    // Only show concerts with more than 1 user interaction (shared)
    return concerts.filter(concert => concert.userInteractions.length > 1);
  }, [concerts, filters.sharedOnly]);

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
      setSearchQuery('');
      setIsSidebarMinimized(false);
      if (!window.matchMedia('(min-width: 1024px)').matches) setSheet('list');
    });
    const heading = document.getElementById(NOT_ON_MAP_ID);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  };

  const filterCount =
    (selectedPreset !== DEFAULT_PRESET ? 1 : 0) +
    filters.friendIds.length +
    (filters.savedOnly ? 1 : 0) +
    (filters.sharedOnly ? 1 : 0);
  const clearFilters = () => {
    setFilters(defaultFilters());
    setSelectedPreset(DEFAULT_PRESET);
    setShowCustomDateRange(false);
  };

  // Handle marker click from map (can have multiple concerts at same location)
  const handleMarkerClick = (concertIds: number[]) => {
    setSelectedConcertIds(concertIds);
  };

  // Trigger viewport recalculation when filtered concerts change
  useEffect(() => {
    // When filters change (e.g., sharedOnly toggle, savedOnly toggle), trigger map to recalculate viewport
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
              {filters.savedOnly && ' • Saved only'}
              {filters.sharedOnly && ' • Shared only'}
              {filters.friendIds.length > 0 && ` • ${filters.friendIds.length} friend${filters.friendIds.length > 1 ? 's' : ''}`}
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
                {filters.friendIds.length}
              </div>
              <div className="text-gray-600 dark:text-gray-400">Friends</div>
            </div>
            <div className="text-center">
              <div className="text-2xl font-bold text-green-600 dark:text-green-400">
                {Math.ceil((filters.endDate - filters.startDate) / (24 * 60 * 60))}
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
                      const today = viewerToday();
                      setFilters({
                        ...filters,
                        startDate: today,
                        endDate: today + preset.days * DAY_SECONDS - 1,
                      });
                      setSelectedPreset(preset.label);
                      setShowCustomDateRange(false);
                    }}
                    className={`px-3 py-2 max-lg:min-h-11 text-sm rounded-lg border transition-colors ${
                      selectedPreset === preset.label && !showCustomDateRange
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
                  <div>
                    <label htmlFor="map-start-date" className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Start Date
                    </label>
                    <input
                      id="map-start-date"
                      type="date"
                      value={unixToDateString(filters.startDate)}
                      onChange={(e) => {
                        const value = e.target.value;
                        // HTML5 date input provides empty string when cleared
                        if (value === '') return;
                        
                        const unixTimestamp = dateStringToUnix(value);
                        if (unixTimestamp !== null) {
                          setFilters((prev) => ({
                            ...prev,
                            startDate: unixTimestamp,
                          }));
                          setSelectedPreset('Custom');
                        }
                      }}
                      min={unixToDateString(viewerToday())}
                      max={unixToDateString(filters.endDate)}
                      className="w-full px-2 py-1 text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="map-end-date" className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                      End Date
                    </label>
                    <input
                      id="map-end-date"
                      type="date"
                      value={unixToDateString(filters.endDate)}
                      onChange={(e) => {
                        const value = e.target.value;
                        // HTML5 date input provides empty string when cleared
                        if (value === '') return;
                        
                        const unixTimestamp = dateStringToUnix(value, true);
                        if (unixTimestamp !== null) {
                          setFilters((prev) => ({
                            ...prev,
                            endDate: unixTimestamp,
                          }));
                          setSelectedPreset('Custom');
                        }
                      }}
                      min={unixToDateString(filters.startDate)}
                      max={unixToDateString(viewerToday() + 365 * DAY_SECONDS - 1)} // 1 year from today
                      className="w-full px-2 py-1 text-sm rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                    />
                  </div>
                  <div className="text-xs text-gray-600 dark:text-gray-400 pt-1">
                    {Math.ceil((filters.endDate - filters.startDate) / (24 * 60 * 60))} days selected
                  </div>
                </div>
              )}
            </div>

            {/* Friends Selector */}
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
                Friends ({filters.friendIds.length}/5)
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
                        filters.friendIds
                      )
                    }}
                  />
                  <span className="text-sm font-medium text-gray-900 dark:text-white">
                    You
                  </span>
                </div>

                {/* Friends List */}
                {friends.length === 0 ? (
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
                        checked={filters.friendIds.includes(friend.id)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            if (filters.friendIds.length < 5) {
                              setFilters({
                                ...filters,
                                friendIds: [...filters.friendIds, friend.id],
                              });
                            }
                          } else {
                            setFilters({
                              ...filters,
                              friendIds: filters.friendIds.filter(id => id !== friend.id),
                            });
                          }
                        }}
                        disabled={!filters.friendIds.includes(friend.id) && filters.friendIds.length >= 5}
                        className="rounded border-gray-300 dark:border-gray-600"
                      />
                      <div 
                        className="w-4 h-4 rounded-full border-2 border-white shadow-sm"
                        style={{ 
                          backgroundColor: getUserColor(
                            friend.id, 
                            userId, 
                            filters.friendIds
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
              </div>
            </div>

            {/* Filters */}
            <div>
              <h2 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
                Filters
              </h2>
              <div className="space-y-1">
                <label className="flex items-center gap-2 p-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={filters.savedOnly}
                    onChange={(e) => setFilters({ ...filters, savedOnly: e.target.checked })}
                    className="rounded border-gray-300 dark:border-gray-600"
                  />
                  <span className="text-sm text-gray-900 dark:text-white">
                    Saved concerts only (interested or going)
                  </span>
                </label>
                <label 
                  className={`flex items-center gap-2 p-2 rounded-lg ${
                    filters.friendIds.length > 0 
                      ? 'hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer' 
                      : 'opacity-50 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={filters.sharedOnly}
                    onChange={(e) => {
                      if (filters.friendIds.length > 0) {
                        setFilters({ ...filters, sharedOnly: e.target.checked });
                      }
                    }}
                    disabled={filters.friendIds.length === 0}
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
            {(filters.friendIds.length > 0 || filters.savedOnly || filters.sharedOnly) && (
              <button
                onClick={clearFilters}
                className="max-lg:hidden flex w-full items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg hover:bg-red-100 dark:hover:bg-red-900/30 transition-colors"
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
                  </div>
                </div>
              )}
              <ConcertMap
                key="concert-map-singleton"
                concerts={filteredConcerts}
                currentUserId={userId}
                selectedFriendIds={filters.friendIds}
                onMarkerClick={handleMarkerClick}
                onViewportChange={setVisibleConcertIds}
                triggerViewportUpdate={triggerViewportUpdate}
              />
              {/* It needs a mouse and room: on a phone the dates are among the filters */}
              <div className="max-lg:hidden">
                <TimelineSlider
                  startDate={filters.startDate}
                  endDate={filters.endDate}
                  minDate={viewerToday()}
                  maxDate={viewerToday() + 365 * DAY_SECONDS - 1} // 1 year
                  onChange={(start, end) => {
                    setFilters({ ...filters, startDate: start, endDate: end });
                    setSelectedPreset('Custom');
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
            selectedFriendIds={filters.friendIds}
            searchQuery={searchQuery}
            onSearch={setSearchQuery}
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
