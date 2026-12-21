'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConcertDrawer, { type ConcertUserState, type TourDate } from './components/ConcertDrawer';
import ConcertFilterBar from './ConcertFilterBar';
import ConcertRow from './ConcertRow';
import rowStyles from './ConcertRow.module.css';
import { useConcertUrl } from './useConcertUrl';
import { isUpcoming } from '@/lib/concertDates';
import { countryOptions, matchesFilters } from '@/lib/concertFilters';
import { followedArtistOptions, sortConcerts } from '@/lib/concertList';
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

export default function ConcertGrid({ initialConcerts, serverToday }: ConcertGridProps) {
  const [concerts, setConcerts] = useState<Concert[]>(initialConcerts);
  // Filters and the open concert live in the URL (app/useConcertUrl.ts).
  const { filters, concertId: selectedConcertId, setFilters, openConcert: openInUrl, closeConcert } = useConcertUrl();
  const { q: searchQuery, past: showPastEvents, sort: sortBy } = filters;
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
        interested: c.interested,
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
      <ConcertFilterBar
        filters={filters}
        onChange={setFilters}
        countries={countries}
        artistNames={artistNames}
        shown={upcomingConcerts.length}
        total={allUpcoming.length}
      />

      <div className="space-y-6 mt-2">
        <section aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className="sr-only">Upcoming concerts</h2>
          {starError && <p role="alert" className="mb-2 text-red-600 dark:text-red-400">{starError}</p>}
          {upcomingConcerts.length === 0 ? (
            <p className="text-center py-12 text-gray-600 dark:text-gray-400">
              No upcoming concerts match.{' '}
              <button
                type="button"
                onClick={() => setFilters({ q: '', when: 0, cc: [], wknd: false, saved: false })}
                className="font-semibold text-red-700 dark:text-red-400 underline underline-offset-[3px]"
              >
                Clear filters
              </button>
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

      <ConcertDrawer
        concertId={selectedConcertId}
        today={today}
        onClose={closeConcert}
        onOpenConcert={openInUrl}
        onUpdated={onConcertUpdated}
        interested={selected?.interested}
        onToggleInterested={toggleInterested}
        starError={starError}
        tourDates={tourDates}
      />
    </div>
  );
}
