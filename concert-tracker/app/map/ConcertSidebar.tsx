'use client';

import { useState, useMemo, type RefObject } from 'react';
import { ChevronRight, Flame, Music, Search, X } from 'lucide-react';
import { MapConcert, NOT_ON_MAP_ID } from '@/app/types/map';
import { concertDay } from '@/lib/concertDates';
import { getUserColor, isConcertShared } from '@/app/lib/mapColors';
import { StatusButtons } from '@/app/components/ConcertStatus';
import Sheet from '@/app/components/Sheet';
import type { ConcertStatus } from '@/lib/concertStatus';
import { saveConcertStatus } from '@/lib/saveStatus';

interface ConcertSidebarProps {
  /** The concerts in the visible part of the map, or those of the marker that was clicked. */
  concerts: MapConcert[];
  /** Concerts whose city has no coordinates yet. */
  notOnMap: MapConcert[];
  /** `concerts` are those of one marker. */
  atMarker: boolean;
  currentUserId: number;
  selectedFriendIds: number[];
  searchQuery: string;
  onSearch: (query: string) => void;
  /** Below 1024 px the list is a bottom sheet over the map. */
  sheetOpen: boolean;
  onCloseSheet: () => void;
  sheetButtonRef: RefObject<HTMLElement>;
  isMinimized: boolean;
  onToggleMinimize: () => void;
  onConcertsUpdate: () => void;
}

export default function ConcertSidebar({
  concerts,
  notOnMap,
  atMarker,
  currentUserId,
  selectedFriendIds,
  searchQuery,
  onSearch,
  sheetOpen,
  onCloseSheet,
  sheetButtonRef,
  isMinimized,
  onToggleMinimize,
  onConcertsUpdate,
}: ConcertSidebarProps) {
  const [saveFailedFor, setSaveFailedFor] = useState<number | null>(null);
  // One save at a time per concert: its buttons wait, so the last tap is what stays.
  const [saving, setSaving] = useState<number[]>([]);

  // Set the user's own mark on a concert
  const setStatus = async (concertId: number, status: ConcertStatus) => {
    setSaveFailedFor(null);
    setSaving((ids) => [...ids, concertId]);
    try {
      await saveConcertStatus(concertId, status);
      // Refresh concerts data without full page reload
      onConcertsUpdate();
    } catch (error) {
      console.error('Failed to save the status:', error);
      setSaveFailedFor(concertId);
    } finally {
      setSaving((ids) => ids.filter((id) => id !== concertId));
    }
  };

  const [listed, listedNotOnMap] = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const found = (list: MapConcert[]) =>
      list
        .filter(
          (concert) =>
            !query ||
            concert.eventName.toLowerCase().includes(query) ||
            concert.venue.toLowerCase().includes(query) ||
            concert.city.toLowerCase().includes(query) ||
            concert.country.name.toLowerCase().includes(query) ||
            concert.artists.some((a) => a.artist.name.toLowerCase().includes(query))
        )
        // In date order: a saved concert is marked, not pinned on top.
        .sort((a, b) => a.dateStart - b.dateStart || a.id - b.id);
    return [found(concerts), found(notOnMap)];
  }, [concerts, notOnMap, searchQuery]);

  // Format date
  const formatDate = (timestamp: number) => {
    const date = concertDay(timestamp);
    return date.toLocaleDateString('en-US', { 
      month: 'short', 
      day: 'numeric', 
      year: 'numeric' 
    });
  };

  // Get primary artist name
  const getPrimaryArtist = (concert: MapConcert) => {
    const primary = concert.artists.find(a => a.isPrimary);
    return primary?.artist.name || concert.artists[0]?.artist.name || 'Unknown Artist';
  };

  // Get user color for concert tile
  const getConcertColor = (concert: MapConcert) => {
    // If concert has current user, use their color
    const hasCurrentUser = concert.userInteractions.some(ui => ui.userId === currentUserId);
    if (hasCurrentUser) {
      return getUserColor(currentUserId, currentUserId, selectedFriendIds);
    }
    
    // Otherwise use first friend's color
    const friendInteraction = concert.userInteractions.find(ui => 
      selectedFriendIds.includes(ui.userId)
    );
    if (friendInteraction) {
      return getUserColor(friendInteraction.userId, currentUserId, selectedFriendIds);
    }
    
    // Fallback
    return getUserColor(currentUserId, currentUserId, selectedFriendIds);
  };

  const card = (concert: MapConcert) => {
    const isShared = isConcertShared(concert.userInteractions);
    const color = getConcertColor(concert);
    const primaryArtist = getPrimaryArtist(concert);
    const ownStatus = concert.userInteractions.find(ui => ui.userId === currentUserId)?.status ?? 'NONE';
    const friendMarks = concert.userInteractions.filter(ui => ui.userId !== currentUserId);

    return (
      <div
        key={concert.id}
        className="relative p-2 rounded-lg border-2 transition-all hover:shadow-md group"
        style={{
          borderColor: color,
          backgroundColor: `${color}10`,
        }}
      >
        {/* Header with the date and the shared indicator */}
        <div className="flex items-start justify-between mb-1.5">
          <div className="text-xs font-semibold text-gray-600 dark:text-gray-400">
            {formatDate(concert.dateStart)}
          </div>
          {isShared && (
            <span title="Shared concert">
              <Flame role="img" aria-label="Shared concert" className="h-4 w-4 text-orange-700 dark:text-orange-400" />
            </span>
          )}
        </div>

        {/* Event name with link */}
        <a
          href={`/concerts/${concert.id}`}
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-sm text-gray-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 line-clamp-2 block mb-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          {concert.eventName}
        </a>

        {/* Location */}
        <div className="flex items-center text-xs text-gray-600 dark:text-gray-400 mb-1">
          <svg className="w-3 h-3 mr-1 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <span className="truncate">
            {concert.city}, {concert.country.name}
          </span>
        </div>

        {/* Friends who saved it, and how */}
        {friendMarks.length > 0 && (
          <ul className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5 text-xs text-gray-700 dark:text-gray-300">
            {friendMarks.map((ui) => (
              <li key={ui.userId} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="w-3 h-3 rounded-full border border-white shadow-sm"
                  style={{ backgroundColor: getUserColor(ui.userId, currentUserId, selectedFriendIds) }}
                />
                {ui.username} is {ui.status === 'GOING' ? 'going' : 'interested'}
              </li>
            ))}
          </ul>
        )}

        <StatusButtons
          variant="small"
          status={ownStatus}
          disabled={saving.includes(concert.id)}
          onChange={(next) => setStatus(concert.id, next)}
          concert={`${primaryArtist}, ${concert.city}, ${formatDate(concert.dateStart)}`}
          className="flex gap-1.5 mt-2"
        />
        {saveFailedFor === concert.id && (
          <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">Couldn&apos;t save. Try again.</p>
        )}
      </div>
    );
  };

  return (
    <>
      {isMinimized && (
        <div className="max-lg:hidden w-12 flex-none bg-white dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700 flex flex-col items-center py-4">
          <button
            onClick={onToggleMinimize}
            className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            title="Show concert list"
          >
            <svg 
              className="w-6 h-6 text-gray-600 dark:text-gray-400" 
              fill="none" 
              stroke="currentColor" 
              viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <div className="mt-4 text-xs text-gray-500 dark:text-gray-400 transform -rotate-90 whitespace-nowrap">
            {listed.length} concerts
          </div>
        </div>
      )}

      <Sheet
        title="Concerts"
        open={sheetOpen}
        onClose={onCloseSheet}
        below="lg"
        openerRef={sheetButtonRef}
        className={
          isMinimized
            ? 'lg:hidden'
            : 'lg:flex lg:w-96 lg:flex-none lg:flex-col lg:border-l lg:border-gray-200 lg:bg-white lg:dark:border-gray-700 lg:dark:bg-gray-800'
        }
      >
        {/* Header */}
        <div className="flex-shrink-0 lg:border-b border-gray-200 dark:border-gray-700 lg:p-4">
          <div className="max-lg:hidden flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Concerts
            </h2>
            <button
              onClick={onToggleMinimize}
              className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              title="Hide concert list"
            >
              <ChevronRight aria-hidden="true" className="h-5 w-5 text-gray-600 dark:text-gray-400" />
            </button>
          </div>

          {/* Search Bar: 16 px of text below 1024 px, or a phone zooms in on it */}
          <div className="relative">
            <input
              type="text"
              placeholder="Search concerts..."
              value={searchQuery}
              onChange={(e) => onSearch(e.target.value)}
              aria-label="Search concerts"
              className="w-full px-9 py-2 text-base lg:text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <Search aria-hidden="true" className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearch('')}
                aria-label="Clear the search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-600"
              >
                <X aria-hidden="true" className="h-4 w-4 text-gray-500 dark:text-gray-400" />
              </button>
            )}
          </div>

          {/* Results count */}
          <div className="mt-2 text-xs text-gray-600 dark:text-gray-400" aria-live="polite">
            {listed.length} {listed.length === 1 ? 'concert' : 'concerts'} {atMarker ? 'at selected location' : 'in this area'}
          </div>
        </div>

        {/* Concert List */}
        <div className="lg:flex-1 lg:overflow-y-auto lg:p-3 max-lg:pb-4 space-y-4">
          {listed.length === 0 && listedNotOnMap.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center p-6">
              <Music aria-hidden="true" className="mb-3 h-10 w-10 text-gray-500 dark:text-gray-400" />
              <p className="text-gray-600 dark:text-gray-400">
                {searchQuery ? 'No concerts match your search' : 'No concerts to display'}
              </p>
            </div>
          ) : (
            <>
              {listed.length > 0 && <div className="grid gap-2 sm:max-lg:grid-cols-2">{listed.map(card)}</div>}
              {listedNotOnMap.length > 0 && (
                <section aria-labelledby={NOT_ON_MAP_ID}>
                  {/* Clear of the sheet's own heading when the note on the map leads here */}
                  <h2 id={NOT_ON_MAP_ID} tabIndex={-1} className="max-lg:scroll-mt-20 font-semibold text-gray-900 dark:text-white outline-none">
                    Not on the map ({listedNotOnMap.length})
                  </h2>
                  <p className="mb-2 text-xs text-gray-600 dark:text-gray-400">
                    We don&apos;t know yet where {listedNotOnMap.length === 1 ? 'its city is' : 'their cities are'}.
                  </p>
                  <div className="grid gap-2 sm:max-lg:grid-cols-2">{listedNotOnMap.map(card)}</div>
                </section>
              )}
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}
