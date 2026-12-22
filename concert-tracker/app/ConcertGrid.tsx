'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConcertDrawer, { type TourDate } from './components/ConcertDrawer';
import ConcertFilterBar from './ConcertFilterBar';
import ConcertLenses from './ConcertLenses';
import ConcertRow from './ConcertRow';
import DigestBanner from './DigestBanner';
import TourCard from './TourCard';
import rowStyles from './ConcertRow.module.css';
import { useConcertUrl } from './useConcertUrl';
import { isUpcoming } from '@/lib/concertDates';
import { activeLens, clearedFilters, countryOptions, lensCounts, matchesFilters, sortOf, toggleLens, tourSortOf, withoutHome, type ListSort } from '@/lib/concertFilters';
import { followedArtistOptions, sortConcerts } from '@/lib/concertList';
import { groupByMonth } from '@/lib/concertRow';
import type { ConcertStatus } from '@/lib/concertStatus';
import type { News } from '@/lib/news';
import type { Digest } from '@/lib/newsDigest';
import type { FlightBrief } from '@/lib/flights/view';
import { onSaved, withSavedMarks, type ConcertUserState } from '@/lib/savedMarks';
import { saveConcertStatus } from '@/lib/saveStatus';
import { groupTours, sortTours, tourKey } from '@/lib/tours';
import { useViewerToday } from '@/lib/useViewerToday';
import type { Visit } from '@/lib/visits';
import { useNews } from './useNews';

/** Mark new rows only while they are fewer than this share of the list. */
const NEWS_MARKER_MAX_SHARE = 0.4;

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
  /** New since the user's previous visit (#40). */
  news?: News | null;
  /** The best flight there (#39); upcoming concerts only. */
  flight?: FlightBrief | null;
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
      favorite?: boolean;
    };
  }[];
};

type ConcertGridProps = {
  initialConcerts: Concert[];
  /** Today as the server sees it (midnight UTC); the browser replaces it with the viewer's own day. */
  serverToday: number;
  /** The user's home city, "Lisbon"; null when none is set: no distances then. */
  homeCity: string | null;
  /** The user has marked an artist as a favorite (#15). */
  hasFavorites: boolean;
  /** "Closer to home" is a non-stop flight of up to about this many hours. */
  nearHours: number;
  /** By lower-case code. */
  countryNames: Record<string, string>;
  visit: Visit;
  /** Only the concerts of this notification (#9); null: all of them. */
  digest: Digest | null;
};

const PAST_PAGE_SIZE = 50;

const SORT_NOTES: Record<Exclude<ListSort, 'date'>, (city: string) => string> = {
  playcount: () => 'Most listened artists first',
  recent: () => 'Recently added first',
  distance: (city) => `Closest to ${city} first`,
};

export default function ConcertGrid({ initialConcerts, serverToday, homeCity, hasFavorites, nearHours, countryNames, visit, digest }: ConcertGridProps) {
  const [concerts, setConcerts] = useState<Concert[]>(() => withSavedMarks(initialConcerts));
  /** "6 concerts marked as seen", for a few seconds. */
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  const { allSeen, since, markAllSeen, error: seenError } = useNews(visit, digest === null);
  // Filters and the open concert live in the URL (app/useConcertUrl.ts).
  const { filters: urlFilters, concertId: selectedConcertId, setFilters, openConcert: openInUrl, closeConcert } = useConcertUrl();
  const filters = useMemo(() => {
    const own = homeCity ? urlFilters : withoutHome(urlFilters);
    // A notification is about these concerts and no others: no lens over them, no past ones.
    return digest ? { ...own, lens: null, past: false } : own;
  }, [urlFilters, homeCity, digest]);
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

  // Only for another list than the one it started with: effects run a little after the
  // page takes taps, and setting that one again would undo a mark pressed meanwhile.
  const listFrom = useRef(initialConcerts);
  useEffect(() => {
    if (listFrom.current === initialConcerts) return;
    listFrom.current = initialConcerts;
    setConcerts(withSavedMarks(initialConcerts));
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

  const everyUpcoming = useMemo(
    () => concerts.filter((c) => isUpcoming(c, today)).map((c) => (allSeen && c.news ? { ...c, news: null } : c)),
    [concerts, today, allSeen]
  );
  /** What this page is about: all of them, or those of a notification. */
  const allUpcoming = useMemo(() => {
    if (!digest) return everyUpcoming;
    const announced = new Set(digest.concertIds);
    return everyUpcoming.filter((c) => announced.has(c.id));
  }, [everyUpcoming, digest]);
  // Markers point out a few rows among many: when half the list is new, they say nothing.
  // All a notification lists is new.
  const showNews = !digest && (filters.lens === 'new' || allUpcoming.filter((c) => c.news).length < allUpcoming.length * NEWS_MARKER_MAX_SHARE);
  // The search box suggests the user's artists on the list.
  const artistNames = useMemo(() => followedArtistOptions(allUpcoming).map((a) => a.name), [allUpcoming]);
  // Country chips count the concerts the list shows: upcoming ones, and the
  // loaded past ones while they're shown (a country may have only those).
  const countries = useMemo(
    () => countryOptions(showPastEvents ? [...allUpcoming, ...pastConcerts] : allUpcoming, filters, today, countryNames),
    [allUpcoming, pastConcerts, showPastEvents, filters, today, countryNames]
  );

  const lenses = useMemo(() => lensCounts(allUpcoming, filters, today), [allUpcoming, filters, today]);

  const applyFilters = useCallback(
    (list: Concert[]) => list.filter((concert) => matchesFilters(concert, filters, today)),
    [filters, today]
  );

  const upcomingConcerts = useMemo(() => sortConcerts(applyFilters(allUpcoming), sortBy), [allUpcoming, applyFilters, sortBy]);

  const byTour = filters.view === 'tours';
  const tours = useMemo(
    () => (byTour ? sortTours(groupTours(allUpcoming, (c) => matchesFilters(c, filters, today)), tourSortOf(filters)) : []),
    [byTour, allUpcoming, filters, today]
  );
  const tourTotal = useMemo(() => (byTour ? groupTours(allUpcoming).length : 0), [byTour, allUpcoming]);
  /** Tours whose dates the user opened (true) or closed (false). */
  const [toggledTours, setToggledTours] = useState<ReadonlyMap<string, boolean>>(new Map());
  /** The only tour left is the answer: its dates are open unless the user closed them. */
  const isExpanded = (key: string) => toggledTours.get(key) ?? tours.length === 1;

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

  // A save that began before this page was left and brought back ends here too,
  // also when it ended while the page was coming back.
  useEffect(() => {
    setConcerts((list) => withSavedMarks(list));
    return onSaved(onConcertUpdated);
  }, [onConcertUpdated]);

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
          // The list may have been replaced while the save was running.
          setStatusLocal(id, s.confirmed);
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

  // The tour's upcoming dates for the drawer.
  const tourDates = useMemo((): TourDate[] => {
    if (!selected) return [];
    const key = tourKey(selected);
    return everyUpcoming
      .filter((c) => tourKey(c) === key)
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
        flight: c.flight ?? null,
      }));
  }, [everyUpcoming, selected]);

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
        showNews={showNews}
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

  /** The "New" lens is on and there is nothing new, whatever the other filters. */
  const newsOver = filters.lens === 'new' && !allUpcoming.some((c) => c.news);
  const lensContext = { homeCity, nearHours, since, allSeen };
  /** "new since 19 Dec: 2 new tours, 1 extra date": rows of one tour are one piece of news. */
  const lensDetail = useMemo(() => {
    if (filters.lens !== 'new') return null;
    const newTours = new Set(upcomingConcerts.filter((c) => c.news === 'tour').map(tourKey)).size;
    const extraDates = upcomingConcerts.filter((c) => c.news === 'date').length;
    const parts = [
      newTours && `${newTours} new ${newTours === 1 ? 'tour' : 'tours'}`,
      extraDates && `${extraDates} extra ${extraDates === 1 ? 'date' : 'dates'}`,
    ].filter(Boolean);
    return (
      <>
        new since {since ?? 'your last visit'}
        {parts.length > 0 && <span className="max-md:hidden">: {parts.join(', ')}</span>}
      </>
    );
  }, [filters.lens, upcomingConcerts, since]);

  const onMarkAllSeen = () => {
    // The button goes away with the news: the focus goes to the card they were on.
    document.querySelector<HTMLElement>('[data-lens=new]')?.focus();
    const n = allUpcoming.filter((c) => c.news).length;
    markAllSeen().then((ok) => {
      if (!ok) return;
      // Nothing is left under the lens: back to the whole list.
      setFilters((now) => (now.lens === 'new' ? { lens: null } : {}));
      setNotice(`${n} ${n === 1 ? 'concert' : 'concerts'} marked as seen`);
    });
  };

  return (
    <div>
      {digest ? (
        <DigestBanner digest={digest} onList={allUpcoming.length} />
      ) : (
        <ConcertLenses
          active={activeLens(filters)}
          counts={lenses}
          context={lensContext}
          // The lenses as they are shown: without a home city, a link's `lens=near` is not one.
          onToggle={(lens) => setFilters((now) => toggleLens(homeCity ? now : withoutHome(now), lens))}
        />
      )}
      <ConcertFilterBar
        filters={filters}
        onChange={setFilters}
        countries={countries}
        artistNames={artistNames}
        shown={upcomingConcerts.length}
        total={allUpcoming.length}
        tours={byTour ? { shown: tours.length, total: tourTotal } : null}
        hasFavorites={hasFavorites}
        canShowPast={digest === null}
        homeCity={homeCity}
        lensContext={lensContext}
        lensDetail={lensDetail}
        notice={notice}
        lensAction={
          filters.lens === 'new' && allUpcoming.some((c) => c.news) ? (
            <button
              type="button"
              onClick={onMarkAllSeen}
              className="min-h-11 md:min-h-9 font-semibold text-blue-800 dark:text-blue-300 underline underline-offset-[3px]"
            >
              Mark all as seen
            </button>
          ) : null
        }
      />

      <div className="space-y-6 mt-2">
        <section aria-labelledby="upcoming-heading">
          <h2 id="upcoming-heading" className="sr-only">Upcoming concerts</h2>
          {seenError && <p role="alert" className="mb-2 text-red-600 dark:text-red-400">Couldn&apos;t mark the concerts as seen. Try again.</p>}
          {statusError && <p role="alert" className="mb-2 text-red-600 dark:text-red-400">{statusError}</p>}
          {digest && allUpcoming.length === 0 ? null : upcomingConcerts.length === 0 ? (
            <p className="text-center py-12 text-gray-600 dark:text-gray-400">
              {newsOver ? 'Nothing new since your last visit.' : 'No upcoming concerts match.'}{' '}
              <button
                type="button"
                onClick={() => setFilters(clearedFilters)}
                className="font-semibold text-red-700 dark:text-red-400 underline underline-offset-[3px]"
              >
                {newsOver ? 'Show all concerts' : 'Clear filters'}
              </button>
            </p>
          ) : byTour ? (
            <div className={`${rowStyles.list} pt-3`}>
              <div className="grid gap-2.5 md:gap-3">
                {tours.map((t) => (
                  <TourCard
                    key={t.key}
                    tour={t}
                    query={searchQuery}
                    expanded={isExpanded(t.key)}
                    onToggle={() => setToggledTours(new Map(toggledTours).set(t.key, !isExpanded(t.key)))}
                    selectedId={selectedConcertId}
                    showDistance={homeCity !== null}
                    byDistance={tourSortOf(filters) === 'distance'}
                    showNews={showNews}
                    onOpen={openConcert}
                    onSetStatus={setStatus}
                  />
                ))}
              </div>
            </div>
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
