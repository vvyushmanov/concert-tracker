'use client';

/**
 * The concert panel (#43): a drawer over the list, so the list never moves.
 * It slides in from the right on wide screens and takes the whole screen on a
 * phone. The open concert lives in the URL (`?concert=123`, see
 * app/useConcertUrl.ts): Back closes it, and a shared link opens it.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { format } from 'date-fns';
import Waiting, { Busy } from '@/app/components/Waiting';
import { concertDay, DAY_SECONDS, isSingleDay, isUpcoming, lastDay } from '@/lib/concertDates';
import { artistsLabel, eventLine, formatPrice, isFestival, parsePrice, rowArtists } from '@/lib/concertRow';
import { isSaved, onlyMarked, STATUS_LABEL, type ConcertStatus } from '@/lib/concertStatus';
import { formatFlight, formatKm } from '@/lib/distance';
import type { ConcertUserState } from '@/lib/savedMarks';
import { saveConcert, type ConcertChange } from '@/lib/saveStatus';
import type { SourceLink } from '@/lib/sourceLinks';
import type { StandIn } from '@/lib/standIn';
import type { TicketLink } from '@/lib/ticketLinks';
import type { TripLink } from '@/lib/trips/saved';
import type { FlightBrief, FlightInfo } from '@/lib/flights/view';
import { ArtistLinks, DateLink, PlaceLinks, type ShowInList } from './ConcertLinks';
import { ArtistPhoto } from './ConcertPicture';
import { StatusButtons, StatusIcon } from './ConcertStatus';
import ConcertSongs from './ConcertSongs';
import { DelistedNotice } from './Delisted';
import { OnlyMarkedNotice } from './OnlyMarked';
import InTrips from './InTrips';
import PlanButtons from './PlanButtons';
import { Lineup } from './SpotifyPlayer';
import TripCard from './TripCard';
import DistanceFromHome, { distanceColor, FlightDetails, FlightTime, hasFlightDetails } from './DistanceFromHome';

interface Concert {
  id: number;
  eventName: string;
  eventUrl: string;
  eventPages: SourceLink[];
  goneFrom: string[];
  dateStart: number;
  dateEnd: number;
  venue: string;
  cityMapping: { originalCity: string };
  countryObj?: { name: string; code: string } | null;
  postalCode: string | null;
  performers: string[];
  imageUrl: string | null;
  standIn: StandIn | null;
  organizer: string | null;
  organizerUrl: string | null;
  ticketLinks: TicketLink[];
  delistedAt: number | null;
  status: ConcertStatus;
  notes: string | null;
  isPrivate: boolean;
  distanceKm: number | null;
  near: boolean;
  homeCity: string | null;
  flights: FlightInfo | null;
  googleCalendar: 'on' | 'off' | null;
  trips: TripLink[];
  artists: {
    id: number;
    artistId: number;
    isPrimary: boolean;
    artist: { id: number; name: string; playcount?: number; followed?: boolean; favorite?: boolean; spotifyId?: string | null };
  }[];
}

/** Another date of the same tour, from the list. */
export interface TourDate {
  id: number;
  dateStart: number;
  city: string;
  country: string;
  delistedAt: number | null;
  status: ConcertStatus;
  distanceKm: number | null;
  near: boolean;
  flight: FlightBrief | null;
}

interface ConcertDrawerProps {
  concertId: number | null;
  /** The viewer's today (midnight UTC), for "in 3 weeks". */
  today: number;
  onClose: () => void;
  /** Show another concert in the drawer (a date of the same tour). */
  onOpenConcert: (id: number) => void;
  /** Show the concerts of a city or a country in the list under the drawer. Without it the link loads them. */
  onShowInList?: ShowInList;
  /** Called after a load: the list may hold an older state. */
  onUpdated?: (state: ConcertUserState) => void;
  /** The list's mark for this concert: one set in the list shows here too. */
  status?: ConcertStatus;
  /** Saves the mark through the list, so list and drawer share one queue. */
  onSetStatus?: (concert: { id: number; status: ConcertStatus }, next: ConcertStatus) => void;
  /** A failed save of a mark from the list, shown here too (the drawer covers the list on phones). */
  statusError?: string | null;
  /** Every upcoming date of this concert's tour, this one included, by date. */
  tourDates?: TourDate[];
}

/** As many names as the title has room for. */
const TITLE_ARTISTS = 6;

const sectionTitle = 'text-[13px] font-semibold text-gray-600 dark:text-gray-400 mb-2';
const button =
  'inline-flex items-center gap-2 min-h-11 px-4 rounded-lg border font-semibold text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const linkRow =
  'flex items-center justify-between gap-2 min-h-11 px-3 py-2.5 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-gray-900 dark:hover:border-gray-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600';
const plainButton = `${button} border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 hover:border-gray-500`;

/**
 * "today", "tomorrow", "in 5 days", "in 3 weeks", "in 4 months", "2 weeks ago". One of several days is
 * "on now" from the first to the last, and over since the last (#287).
 */
export function relativeDay(concert: { dateStart: number; dateEnd?: number | null }, today: number): string {
  const last = lastDay(concert);
  if (!isSingleDay(concert) && concert.dateStart <= today && today <= last) return 'on now';
  const d = Math.round(((last < today ? last : concert.dateStart) - today) / DAY_SECONDS);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d === -1) return 'yesterday';
  const n = Math.abs(d);
  const span = n < 14 ? `${n} days` : n < 63 ? `${Math.round(n / 7)} weeks` : n < 730 ? `${Math.round(n / 30.44)} months` : `${Math.round(n / 365.25)} years`;
  return d > 0 ? `in ${span}` : `${span} ago`;
}

function Icon({ d, className = 'w-5 h-5', filled = false }: { d: string; className?: string; filled?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`${className} flex-none`}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

const ICONS = {
  close: 'M6 6l12 12M18 6 6 18',
  ext: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  cal: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  plane: 'M20 15.5v-1.6l-7.5-4.7V4a1 1 0 0 0-2 0v5.2L3 13.9v1.6l7.500-2.300v5l-2 1.500V21l3-.9 3 .9v-1.300l-2-1.500v-5z',
  pin: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
};

/** What the drawer shows and holds for one concert. */
interface Shown {
  /** The id it was opened with; null: closed. */
  of: number | null;
  concert: Concert | null;
  loadError: string | null;
  noteDraft: string;
  isSaving: boolean;
  saveError: string | null;
  noteSaved: boolean;
  showImageModal: boolean;
}
const nothingOf = (of: number | null): Shown =>
  ({ of, concert: null, loadError: null, noteDraft: '', isSaving: false, saveError: null, noteSaved: false, showImageModal: false });

export default function ConcertDrawer({
  concertId,
  today,
  onClose,
  onOpenConcert,
  onShowInList,
  onUpdated,
  status: listStatus,
  onSetStatus,
  statusError,
  tourDates = [],
}: ConcertDrawerProps) {
  const [shown, setShown] = useState(() => nothingOf(concertId));
  // Another concert, or none: nothing of the one before shows under the new id.
  if (shown.of !== concertId) setShown(nothingOf(concertId));
  const { concert, loadError, noteDraft, isSaving, saveError, noteSaved, showImageModal } = shown;
  const loading = concertId !== null && concert === null && loadError === null;
  /** What came of a request for `id`: nothing, if the user has moved on to another concert since. */
  const show = (id: number | null, part: Partial<Shown>) => setShown((now) => (now.of === id ? { ...now, ...part } : now));

  const drawerRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const imageButtonRef = useRef<HTMLButtonElement>(null);
  const closeImageButtonRef = useRef<HTMLButtonElement>(null);
  const showImageModalRef = useRef(false);
  const onUpdatedRef = useRef(onUpdated);
  const onOpenConcertRef = useRef(onOpenConcert);
  // A layout effect: it runs before the effects below and before anything can be pressed.
  useLayoutEffect(() => {
    showImageModalRef.current = showImageModal;
    onUpdatedRef.current = onUpdated;
    onOpenConcertRef.current = onOpenConcert;
  });

  const closeImage = () => {
    setShown((now) => ({ ...now, showImageModal: false }));
    requestAnimationFrame(() => imageButtonRef.current?.focus());
  };

  useEffect(() => {
    if (showImageModal) closeImageButtonRef.current?.focus();
  }, [showImageModal]);

  useEffect(() => {
    if (!concertId) return;

    // Abort the previous request: a slow response for the concert opened
    // before must not land after the one for the concert opened now.
    const controller = new AbortController();
    (async () => {
      try {
        const readAt = performance.now();
        const response = await fetch(`/api/concerts/${concertId}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (controller.signal.aborted) return;
        // An old id of a merged duplicate: the API returned the surviving
        // concert. Show it and swap the URL to the canonical id (a replace);
        // the effect then re-runs for that id, and the PATCH uses data.id.
        if (data.id !== concertId) onOpenConcertRef.current(data.id);
        show(concertId, { concert: data, noteDraft: data.notes || '' });
        // The list may hold an older state (changed in another tab, say).
        onUpdatedRef.current?.({ id: data.id, status: data.status, notes: data.notes, isPrivate: data.isPrivate, readAt });
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to load concert:', err);
        show(concertId, {
          loadError: err instanceof Error && err.message === 'HTTP 404' ? "This concert isn't here any more." : "Couldn't load this concert.",
        });
      }
    })();
    return () => controller.abort();
  }, [concertId]);

  // Move focus into the drawer when it opens or shows another concert, and
  // to its top.
  useEffect(() => {
    if (!concertId) return;
    if (drawerRef.current) drawerRef.current.scrollTop = 0;
    closeButtonRef.current?.focus({ preventScroll: true });
  }, [concertId]);

  // Esc closes the poster first, then the drawer.
  useEffect(() => {
    if (!concertId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (showImageModalRef.current) closeImage();
      else onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [concertId, onClose]);

  /**
   * Save the user's state (the list hears of it from lib/savedMarks.ts) and, if this
   * concert is still on screen, update the drawer; `done`: what else it shows then.
   */
  const patch = async (change: ConcertChange, done: Partial<Shown> = {}) => {
    if (!concert) return;
    show(concertId, { isSaving: true, saveError: null });
    try {
      const updated = await saveConcert(concert.id, change);
      setShown((now) => {
        // Closed and opened again meanwhile: what it asks for now brings the change.
        if (now.of !== concertId || !now.concert) return now;
        // Opened again and already loaded, with the note from before the save.
        const older = !now.isSaving && now.noteDraft === (now.concert.notes || '');
        const noteDraft = older ? updated.notes || '' : now.noteDraft;
        return { ...now, concert: updated, noteDraft, isSaving: false, ...done };
      });
    } catch (err) {
      console.error('Failed to save:', err);
      show(concertId, { isSaving: false, saveError: "Couldn't save. Try again." });
    }
  };

  // The mark the list shows wins: the list owns its saving.
  const listOwnsStatus = onSetStatus !== undefined && listStatus !== undefined;
  const status = listOwnsStatus ? listStatus : (concert?.status ?? 'NONE');
  const setStatus = (next: ConcertStatus) => {
    if (!concert) return;
    if (listOwnsStatus) onSetStatus({ id: concert.id, status }, next);
    else patch({ status: next });
  };
  const noteDirty = concert !== null && (noteDraft.trim() || null) !== (concert.notes || null);
  const saveNote = () => patch({ notes: noteDraft.trim() || null }, { noteSaved: true });

  const open = concertId !== null;
  const start = concert ? concertDay(concert.dateStart) : null;
  const end = concert ? concertDay(concert.dateEnd) : null;
  const singleDay = concert ? isSingleDay(concert) : true;
  // The row helpers read performers as the stored JSON text; the API parsed it.
  const asRow = concert ? { ...concert, performers: JSON.stringify(concert.performers) } : null;
  const names = asRow ? rowArtists(asRow) : [];
  const title = artistsLabel(names, TITLE_ARTISTS);
  const what = asRow ? (isFestival(asRow) ? `Festival · ${asRow.eventName}` : eventLine(asRow, names.slice(0, TITLE_ARTISTS))) : null;
  const lineup = concert ? (concert.performers.length ? concert.performers : concert.artists.map((a) => a.artist.name)) : [];
  const otherDates = concert && tourDates.length > 1 && tourDates.some((t) => t.id === concert.id) ? tourDates : [];

  return (
    <>
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="false"
        aria-labelledby={concert ? 'concert-drawer-title' : undefined}
        aria-label={concert ? undefined : 'Concert details'}
        aria-hidden={!open}
        tabIndex={-1}
        className={`fixed inset-y-0 right-0 z-50 w-full sm:w-[460px] pr-[env(safe-area-inset-right)] overflow-y-auto bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-700 shadow-[-18px_0_40px_rgba(0,0,0,0.2)] duration-200 ease-out motion-reduce:transition-none ${
          // Opening: visible at once, so the close button can take the focus.
          // Closing: hidden only after the slide.
          open ? 'translate-x-0 visible transition-transform' : 'translate-x-[105%] invisible transition-[transform,visibility]'
        }`}
      >
        {open && (
          <>
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 pl-5 pr-3 py-2.5 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
              <span className="text-[13px] text-gray-600 dark:text-gray-400 truncate">
                {concert && start ? `${format(start, 'd MMM')} · ${concert.cityMapping.originalCity}` : 'Concert details'}
              </span>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={onClose}
                aria-label="Close details"
                title="Close (Esc)"
                className="w-11 h-11 grid place-items-center rounded-lg bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <Icon d={ICONS.close} />
              </button>
            </div>

            {loading ? (
              <Waiting className="p-5">Loading the concert…</Waiting>
            ) : loadError ? (
              <p role="alert" className="p-5 text-red-600 dark:text-red-400">{loadError}</p>
            ) : concert && start && end ? (
              <div className="grid gap-[18px] px-5 pt-[18px] pb-10">
                {concert.imageUrl && (
                  <button
                    type="button"
                    ref={imageButtonRef}
                    aria-label="Enlarge the poster"
                    onClick={() => show(concertId, { showImageModal: true })}
                    className="relative block w-full h-32 sm:h-60 rounded-xl overflow-hidden bg-gray-950 cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                  >
                    <Image src={concert.imageUrl} alt={`Poster: ${concert.eventName}`} fill sizes="460px" className="object-contain" />
                  </button>
                )}
                <ArtistPhoto standIn={concert.standIn} sizes="460px" className="h-32 rounded-xl sm:h-60" />

                <div>
                  <h2 id="concert-drawer-title" className="text-[34px] leading-[1.05] font-bold tracking-tight">
                    {title ? <ArtistLinks names={names} artists={concert.artists} max={TITLE_ARTISTS} /> : concert.eventName}
                  </h2>
                  {what && <p className="mt-1 text-[15px] text-gray-700 dark:text-gray-300">{what}</p>}
                </div>

                <DelistedNotice concert={concert} past={!isUpcoming(concert, today)} />
                {onlyMarked({ ...concert, status }) && isUpcoming(concert, today) && <OnlyMarkedNotice />}

                <dl className="grid gap-2.5 m-0">
                  <div className="grid grid-cols-[22px_1fr] gap-2.5">
                    <dt className="text-gray-500 dark:text-gray-400 pt-px">
                      <Icon d={ICONS.cal} />
                      <span className="sr-only">Date</span>
                    </dt>
                    <dd className="m-0">
                      <DateLink dateStart={concert.dateStart}>
                        {format(start, 'EEEE d MMMM yyyy')}
                        {!singleDay && ` – ${format(end, 'EEEE d MMMM')}`}
                      </DateLink>
                      <small className="mt-1 block text-sm text-gray-600 dark:text-gray-400">{relativeDay(concert, today)}</small>
                    </dd>
                  </div>
                  <div className="grid grid-cols-[22px_1fr] gap-2.5">
                    <dt className="text-gray-500 dark:text-gray-400 pt-px">
                      <Icon d={ICONS.pin} />
                      <span className="sr-only">Place</span>
                    </dt>
                    <dd className="m-0">
                      <PlaceLinks concert={concert} onShowInList={onShowInList} />
                      <DistanceFromHome concert={concert} className="mt-1 block text-sm" />
                    </dd>
                  </div>
                  {hasFlightDetails(concert.flights) && (
                    <div className="grid grid-cols-[22px_1fr] gap-2.5">
                      <dt className="text-gray-500 dark:text-gray-400 pt-px">
                        <Icon d={ICONS.plane} />
                        <span className="sr-only">Flight</span>
                      </dt>
                      <dd className="m-0">
                        <FlightDetails flights={concert.flights} concert={concert} />
                      </dd>
                    </div>
                  )}
                </dl>

                <StatusButtons
                  status={status}
                  onChange={setStatus}
                  concert={`${title || concert.eventName}, ${concert.cityMapping.originalCity}, ${format(start, 'd MMM')}`}
                  disabled={isSaving && !listOwnsStatus}
                  className="grid grid-cols-2 gap-2 [&>button]:justify-center"
                />

                {(saveError || statusError) && (
                  <p role="alert" className="-mt-2 text-sm text-red-600 dark:text-red-400">{saveError || statusError}</p>
                )}

                {isUpcoming(concert, today) && <PlanButtons key={`plan-${concert.id}`} concert={{ ...concert, status }} className="-mt-2.5" />}

                <InTrips trips={concert.trips} className="-my-2.5" />
                <TripCard key={`trip-${concert.id}`} concert={concert} today={today} heading="h3" headingClass={sectionTitle} />

                <section aria-labelledby="links-h">
                  <h3 id="links-h" className={sectionTitle}>{concert.ticketLinks.length > 0 ? 'Tickets' : 'More about it'}</h3>
                  <div className="grid gap-1.5">
                    {concert.ticketLinks.map((link) => {
                      const p = parsePrice(link.price);
                      return (
                        <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer" className={linkRow}>
                          <span className="truncate">{link.vendor || 'Tickets'}</span>
                          <b className="flex items-center gap-1.5 whitespace-nowrap">
                            {p ? formatPrice(p, true) : (link.price ?? '')}
                            <Icon d={ICONS.ext} className="w-4 h-4" />
                          </b>
                        </a>
                      );
                    })}
                    {concert.eventPages.map(({ url, site }) => (
                      <a key={url} href={url} target="_blank" rel="noopener noreferrer" className={linkRow}>
                        Event page
                        <span className="flex items-center gap-1.5 min-w-0 text-gray-600 dark:text-gray-400">
                          <span className="truncate">{site}</span>
                          <Icon d={ICONS.ext} className="w-4 h-4 flex-none" />
                        </span>
                      </a>
                    ))}
                  </div>
                </section>

                {lineup.length > 0 && (
                  <section aria-labelledby="lineup-h">
                    <h3 id="lineup-h" className={sectionTitle}>Line-up · your artists highlighted</h3>
                    <Lineup key={concert.id} names={lineup} artists={concert.artists} />
                  </section>
                )}

                <ConcertSongs key={`songs-${concert.id}`} concertId={concert.id} heading="h3" headingClass={sectionTitle} />

                {otherDates.length > 0 && (
                  <section aria-labelledby="tour-h">
                    <h3 id="tour-h" className={sectionTitle}>All {otherDates.length} dates of this tour</h3>
                    <div className="grid">
                      {otherDates.map((t) => {
                        const cur = t.id === concert.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => !cur && onOpenConcert(t.id)}
                            aria-current={cur ? 'true' : undefined}
                            className={`grid grid-cols-[86px_minmax(0,1fr)_auto] items-baseline gap-2.5 py-2 px-1.5 text-left border-b border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 ${
                              cur ? 'font-bold' : ''
                            }`}
                          >
                            <span>{format(concertDay(t.dateStart), 'EEE d MMM')}</span>
                            <span className="truncate">
                              {t.city}, {t.country}
                              {isSaved(t.status) && (
                                <span className="inline-flex items-center gap-1 ml-2 align-middle text-sm font-normal text-gray-600 dark:text-gray-400">
                                  <StatusIcon status={t.status} filled className="w-4 h-4" />
                                  {STATUS_LABEL[t.status]}
                                </span>
                              )}
                              {t.delistedAt != null && (
                                <span className="block text-sm font-normal text-amber-800 dark:text-amber-300">No longer listed</span>
                              )}
                            </span>
                            {t.distanceKm !== null && (
                              <span className="text-sm font-normal text-gray-600 dark:text-gray-400">
                                {formatFlight(t.distanceKm) ? (
                                  <FlightTime km={t.distanceKm} flight={t.flight} />
                                ) : (
                                  <span className={distanceColor(t.near)}>{formatKm(t.distanceKm)}</span>
                                )}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                <section>
                  <h3 className={sectionTitle}>
                    <label htmlFor="concert-note">Your notes</label>
                  </h3>
                  <textarea
                    id="concert-note"
                    value={noteDraft}
                    onChange={(e) => show(concertId, { noteDraft: e.target.value, noteSaved: false })}
                    rows={3}
                    placeholder="Flights, who's going, anything"
                    className="w-full p-2.5 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800"
                  />
                  <div className="mt-1.5 flex items-center gap-3 min-h-11" aria-live="polite">
                    {noteDirty ? (
                      <>
                        <button type="button" onClick={saveNote} disabled={isSaving} className={`${plainButton} disabled:opacity-50`}>
                          {isSaving ? <Busy>Saving…</Busy> : 'Save note'}
                        </button>
                        <button
                          type="button"
                          onClick={() => show(concertId, { noteDraft: concert.notes || '' })}
                          className="text-sm font-semibold underline underline-offset-2 text-gray-600 dark:text-gray-400"
                        >
                          Undo changes
                        </button>
                      </>
                    ) : (
                      noteSaved && <span className="text-sm text-gray-600 dark:text-gray-400">Note saved</span>
                    )}
                  </div>
                </section>

                <label className="flex items-center gap-2.5 min-h-11 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!concert.isPrivate}
                    disabled={isSaving}
                    onChange={() => patch({ isPrivate: !concert.isPrivate })}
                    className="w-5 h-5 accent-red-700 dark:accent-red-400"
                  />
                  Show on friends&apos; map
                </label>

                {concert.organizer && (
                  <p className="text-sm text-gray-600 dark:text-gray-400">
                    Organizer:{' '}
                    {concert.organizerUrl ? (
                      <a href={concert.organizerUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                        {concert.organizer}
                      </a>
                    ) : (
                      concert.organizer
                    )}
                  </p>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>

      {showImageModal && concert?.imageUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Poster: ${concert.eventName}`}
          className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/90"
          onClick={closeImage}
          onKeyDown={(e) => {
            // The close button is the only control: keep Tab on it.
            if (e.key === 'Tab') {
              e.preventDefault();
              closeImageButtonRef.current?.focus();
            }
          }}
        >
          <button
            ref={closeImageButtonRef}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              closeImage();
            }}
            className="absolute top-4 right-4 w-11 h-11 grid place-items-center rounded-full bg-white/10 hover:bg-white/20 text-white"
            aria-label="Close the poster"
          >
            <Icon d={ICONS.close} />
          </button>
          <div className="relative max-w-5xl max-h-[90vh] w-full h-full" onClick={(e) => e.stopPropagation()}>
            <Image src={concert.imageUrl} alt={`Poster: ${concert.eventName}`} fill sizes="100vw" className="object-contain" />
          </div>
        </div>
      )}
    </>
  );
}
