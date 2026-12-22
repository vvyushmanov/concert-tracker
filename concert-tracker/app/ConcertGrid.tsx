'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConcertDrawer, { type ConcertUserState, type TourDate } from './components/ConcertDrawer';
import ConcertFilterBar from './ConcertFilterBar';
import ConcertLenses from './ConcertLenses';
import ConcertRow from './ConcertRow';
import rowStyles from './ConcertRow.module.css';
import { useConcertUrl } from './useConcertUrl';
import { isUpcoming } from '@/lib/concertDates';
import { activeLens, clearedFilters, countryOptions, lensCounts, matchesFilters, sortOf, toggleLens, withoutHome, type ListSort } from '@/lib/concertFilters';
import { followedArtistOptions, sortConcerts } from '@/lib/concertList';
import { groupByMonth } from '@/lib/concertRow';
import type { ConcertStatus } from '@/lib/concertStatus';
import { saveConcertStatus } from '@/lib/saveStatus';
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
  delistedAt: number | null;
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
  status: ConcertStatus;
  notes: string | null;
  isPrivate: boolean;
  distanceKm: number | null;
  near: boolean;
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
  /** The user's home city, "Lisbon"; null when none is set: no distances then. */
  homeCity: string | null;
  /** "Closer to home" is a flight of up to this many hours. */
  nearHours: number;
};

const PAST_PAGE_SIZE = 50;

const SORT_NOTES: Record<Exclude<ListSort, 'date'>, (city: string) => string> = {
  playcount: () => 'Most listened artists first',
  recent: () => 'Recently added first',
  distance: (city) => `Closest to ${city} first`,
};

export default function ConcertGrid({ initialConcerts, serverToday, homeCity, nearHours }: ConcertGridProps) {
  const [concerts, setConcerts] = useState<Concert[]>(initialConcerts);
  // Filters and the open concert live in the URL (app/useConcertUrl.ts).
  const { filters: urlFilters, concertId: selectedConcertId, setFilters, openConcert: openInUrl, closeConcert } = useConcertUrl();
  const filters = useMemo(() => (homeCity ? urlFilters : withoutHome(urlFilters)), [urlFilters, homeCity]);
  const { q: searchQuery, past: showPastEvents } = filters;
  const sortBy = sortOf(filters);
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

  const allUpcoming = useMemo(() => concerts.filter((c) => isUpcoming(c, today)), [concerts, today]);
  // The search box suggests the user's artists on the list.
  const artistNames = useMemo(() => followedArtistOptions(allUpcoming).map((a) => a.name), [allUpcoming]);
  // Country chips count the concerts the list shows: upcoming ones, and the
  // loaded past ones while they're shown (a country may have only those).
  const countries = useMemo(
    () => countryOptions(showPastEvents ? [...allUpcoming, ...pastConcerts] : allUpcoming, filters, today),
    [allUpcoming, pastConcerts, showPastEvents, filters, today]
  );

  const lenses = useMemo(() => lensCounts(allUpcoming, filters, today), [allUpcoming, filters, today]);

  const applyFilters = useCallback(
    (list: Concert[]) => list.filter((concert) => matchesFilters(concert, filters, today)),
    [filters, today]
  );

  const upcomingConcerts = useMemo(() => sortConcerts(applyFilters(allUpcoming), sortBy), [allUpcoming, applyFilters, sortBy]);

  const visiblePast = useMemo(() => {
    const filtered = applyFilters(pastConcerts);
    // Newest first when sorted by date; any other sort as chosen.
    return sortBy === 'date' ? [...filtered].sort((a, b) => b.dateStart - a.dateStart || b.id - a.id) : sortConcerts(filtered, sortBy);
  }, [pastConcerts, applyFilters, sortBy]);

  const openConcert = (id: number, opener: HTMLElement) => {
    openerRef.current = opener;
    openInUrl(id);
  };

  // Focus goes back to the row that opened the drawer, whichever way it
  // closed (the button, Esc, or Back).
  const wasOpen = useRef(selectedConcertId !== null);
  useEffect(() => {
    if (wasOpen.current && selectedConcertId === null) {
      const opener = openerRef.current;
      if (opener?.isConnected) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
    }
    wasOpen.current = selectedConcertId !== null;
  }, [selectedConcertId]);

  // The mark on each concert, from the row and from the panel alike: what
  // the server has (confirmed) and what the user asked for last (wanted).
  // One request at a time per concert, until the two agree, so the last
  // click is what ends up saved. An entry lives only while saving.
  const statusSync = useRef(new Map<number, { confirmed: ConcertStatus; wanted: ConcertStatus }>());
  // When a concert's mark last changed (a click, or a save finishing): state
  // read before that is old.
  const statusSetAt = useRef(new Map<number, number>());
  const [statusError, setStatusError] = useState<string | null>(null);

  const setStatusLocal = useCallback((id: number, value: ConcertStatus) => {
    const merge = (list: Concert[]) => list.map((c) => (c.id === id ? { ...c, status: value } : c));
    setConcerts(merge);
    setPastConcerts(merge);
  }, []);

  // State from the panel: loaded from the server, or notes and privacy saved
  // there. Its mark counts only if it was read after the last click on it and
  // no save of it is running. The image before #35 sends none (a rollout).
  const onConcertUpdated = useCallback((state: ConcertUserState) => {
    const keepStatus =
      statusSync.current.has(state.id) || (statusSetAt.current.get(state.id) ?? -Infinity) >= state.readAt;
    const merge = (list: Concert[]) =>
      list.map((c) =>
        c.id === state.id
          ? { ...c, status: keepStatus ? c.status : (state.status ?? c.status), notes: state.notes, isPrivate: state.isPrivate }
          : c
      );
    setConcerts(merge);
    setPastConcerts(merge);
  }, []);

  const setStatus = useCallback(
    (concert: { id: number; status: ConcertStatus }, next: ConcertStatus) => {
      const id = concert.id;
      statusSetAt.current.set(id, performance.now());
      setStatusError(null);
      setStatusLocal(id, next);
      const running = statusSync.current.get(id);
      if (running) {
        running.wanted = next;
        return;
      }
      const s = { confirmed: concert.status, wanted: next };
      statusSync.current.set(id, s);
      (async () => {
        try {
          while (s.wanted !== s.confirmed) {
            const value = s.wanted;
            await saveConcertStatus(id, value);
            s.confirmed = value;
          }
        } catch (err) {
          console.error('Failed to save:', err);
          s.wanted = s.confirmed;
          setStatusLocal(id, s.confirmed);
          setStatusError("Couldn't save your choice. Try again.");
        } finally {
          statusSync.current.delete(id);
          statusSetAt.current.set(id, performance.now());
        }
      })();
    },
    [setStatusLocal]
  );

  const selected = useMemo(
    () => [...concerts, ...pastConcerts].find((c) => c.id === selectedConcertId),
    [concerts, pastConcerts, selectedConcertId]
  );

  // The tour's upcoming dates for the drawer: concerts with the same event name.
  const tourDates = useMemo((): TourDate[] => {
    if (!selected) return [];
    return allUpcoming
      .filter((c) => c.eventName === selected.eventName)
      .sort((a, b) => a.dateStart - b.dateStart || a.id - b.id)
      .map((c) => ({
        id: c.id,
        dateStart: c.dateStart,
        city: c.cityMapping.originalCity,
        country: c.countryObj?.name ?? '',
        delistedAt: c.delistedAt,
        status: c.status,
        distanceKm: c.distanceKm,
        near: c.near,
      }));
  }, [allUpcoming, selected]);

  const renderRows = (list: Concert[], past: boolean, idPrefix: string) => {
    const row = (concert: Concert, underMonth: boolean) => (
      <ConcertRow
        key={concert.id}
        concert={concert}
        query={searchQuery}
        underMonth={underMonth}
        selected={concert.id === selectedConcertId}
        past={past}
        showDistance={homeCity !== null}
        markNear={filters.lens !== 'near'}
        onOpen={openConcert}
        onSetStatus={setStatus}
      />
    );
    if (sortBy !== 'date') return <div className={rowStyles.list}>{list.map((c) => row(c, false))}</div>;
    return (
      <div className={rowStyles.list}>
        {groupByMonth(list).map((month) => (
          <Fragment key={month.key}>
            <h3
              id={`${idPrefix}-${month.key}`}
              style={{ top: 'calc(3rem + var(--concert-bar-h, 0px))' }}
              className="sticky z-10 flex items-baseline justify-between gap-4 bg-gray-50 dark:bg-gray-900 pt-4 pb-1.5 border-b-2 border-gray-900 dark:border-gray-200"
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

  return (
    <div>
      <ConcertLenses
        active={activeLens(filters)}
        counts={lenses}
        homeCity={homeCity}
        nearHours={nearHours}
        // The lenses as they are shown: without a home city, a link's `lens=near` is not one.
        onToggle={(lens) => setFilters((now) => toggleLens(homeCity ? now : withoutHome(now), lens))}
      />
      <ConcertFilterBar
        filters={filters}
        onChange={setFilters}
        countries={countries}
        artistNames={artistNames}
        shown={upcomingConcerts.length}
        total={allUpcoming.length}
        homeCity={homeCity}
        nearHours={nearHours}
      />

      <div className="space-y-6 mt-2">
        <section aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className="sr-only">Upcoming concerts</h2>
          {statusError && <p role="alert" className="mb-2 text-red-600 dark:text-red-400">{statusError}</p>}
          {upcomingConcerts.length === 0 ? (
            <p className="text-center py-12 text-gray-600 dark:text-gray-400">
              No upcoming concerts match.{' '}
              <button
                type="button"
                onClick={() => setFilters(clearedFilters)}
                className="font-semibold text-red-700 dark:text-red-400 underline underline-offset-[3px]"
              >
                Clear filters
              </button>
            </p>
          ) : (
            <>
              {/* Without month headers the order needs a name: on a phone the sort is behind "Filters".
                  With "closer to home" the status line says it. */}
              {sortBy !== 'date' && !(filters.lens === 'near' && sortBy === 'distance') && (
                <p className="pt-2 pb-1.5 text-[13px] text-gray-600 dark:text-gray-400">{SORT_NOTES[sortBy](homeCity ?? '')}</p>
              )}
              {renderRows(upcomingConcerts, false, 'upcoming')}
            </>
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

      <ConcertDrawer
        concertId={selectedConcertId}
        today={today}
        onClose={closeConcert}
        onOpenConcert={openInUrl}
        onUpdated={onConcertUpdated}
        status={selected?.status}
        onSetStatus={setStatus}
        statusError={statusError}
        tourDates={tourDates}
      />
    </div>
  );
}
