'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import { ArrowLeft, ExternalLink, Lock, Ticket, Users } from 'lucide-react';
import { format } from 'date-fns';
import Waiting, { Busy } from '@/app/components/Waiting';
import { concertDay, isSingleDay, isUpcoming, serverToday } from '@/lib/concertDates';
import { useViewerToday } from '@/lib/useViewerToday';
import { onlyMarked, type ConcertStatus } from '@/lib/concertStatus';
import { filterPageHref } from '@/lib/concertFilters';
import { saveConcert } from '@/lib/saveStatus';
import type { SourceLink } from '@/lib/sourceLinks';
import type { StandIn } from '@/lib/standIn';
import type { TicketLink } from '@/lib/ticketLinks';
import { useFilterQuery } from '@/app/useFilterQuery';
import { ArtistPhoto } from '@/app/components/ConcertPicture';
import { StatusButtons } from '@/app/components/ConcertStatus';
import { DelistedNotice } from '@/app/components/Delisted';
import { OnlyMarkedNotice } from '@/app/components/OnlyMarked';
import InTrips from '@/app/components/InTrips';
import PlanButtons from '@/app/components/PlanButtons';
import { Lineup } from '@/app/components/SpotifyPlayer';
import { DateLink, PlaceLinks } from '@/app/components/ConcertLinks';
import ConcertSongs from '@/app/components/ConcertSongs';
import TripCard from '@/app/components/TripCard';
import DistanceFromHome, { FlightDetails, hasFlightDetails } from '@/app/components/DistanceFromHome';
import type { FlightInfo } from '@/lib/flights/view';
import type { TripLink } from '@/lib/trips/saved';

interface Concert {
  id: number;
  eventName: string;
  eventUrl: string;
  eventPages: SourceLink[];
  goneFrom: string[];
  dateStart: number;
  dateEnd: number;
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
    artist: {
      id: number;
      name: string;
      imageUrl: string | null;
      playcount?: number;
      followed?: boolean;
      spotifyId?: string | null;
    };
  }[];
}

export default function ConcertDetailPage() {
  const params = useParams();
  const filterQuery = useFilterQuery();
  const router = useRouter();
  const [concert, setConcert] = useState<Concert | null>(null);
  const [loading, setLoading] = useState(true);
  const today = useViewerToday(serverToday());
  const [error, setError] = useState<'gone' | 'failed' | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editNotes, setEditNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** The mark or "Hide from friends" wasn't saved. */
  const [markError, setMarkError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const search = window.location.search;
    const fetchConcert = async () => {
      try {
        const response = await fetch(`/api/concerts/${params.id}`, { signal: controller.signal });
        // 400: what the address has isn't a concert's number.
        if (response.status === 404 || response.status === 400) return setError('gone');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (controller.signal.aborted) return;
        // An old id of a merged duplicate: the API returned the surviving one.
        if (data.id !== Number(params.id)) {
          router.replace(`/concerts/${data.id}${search}`);
        }
        setConcert(data);
        setEditNotes(data.notes || '');
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to load concert:', err);
        setError('failed');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchConcert();
    return () => controller.abort();
  }, [params.id, router]);

  const setStatus = async (next: ConcertStatus) => {
    if (!concert) return;
    
    setIsSaving(true);
    setMarkError(false);
    try {
      setConcert(await saveConcert(concert.id, { status: next }));
    } catch (err) {
      console.error('Failed to save the status:', err);
      setMarkError(true);
    } finally {
      setIsSaving(false);
    }
  };

  const togglePrivacy = async () => {
    if (!concert) return;
    
    setIsSaving(true);
    setMarkError(false);
    try {
      setConcert(await saveConcert(concert.id, { isPrivate: !concert.isPrivate }));
    } catch (err) {
      console.error('Failed to update privacy status:', err);
      setMarkError(true);
    } finally {
      setIsSaving(false);
    }
  };

  const saveNotes = async () => {
    if (!concert) return;
    
    setIsSaving(true);
    setSaveError(null);
    try {
      const updated = await saveConcert(concert.id, { notes: editNotes.trim() || null });
      setConcert(updated);
      setEditNotes(updated.notes || '');
      setIsEditing(false);
    } catch (err) {
      console.error('Failed to save notes:', err);
      setSaveError("Couldn't save the note. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-page p-8 bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <Waiting>Loading the concert…</Waiting>
      </div>
    );
  }

  if (error || !concert) {
    return (
      <div className="min-h-page p-8 bg-gray-50 dark:bg-gray-900 flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-3xl font-bold mb-4">{error === 'failed' ? "Couldn't load this concert" : 'Concert Not Found'}</h1>
          <p className="text-gray-600 dark:text-gray-400 mb-4">{error === 'failed' ? 'Try again later.' : "This concert isn't here any more."}</p>
          <Link
            href={filterPageHref('/', filterQuery)}
            className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400 hover:underline"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
            Back to all concerts
          </Link>
        </div>
      </div>
    );
  }

  const startDate = concertDay(concert.dateStart);
  const endDate = concertDay(concert.dateEnd);
  const isSameDay = isSingleDay(concert);
  const yourArtists = concert.artists.filter((ac) => ac.artist.followed);

  return (
    <div className="min-h-page bg-gray-50 dark:bg-gray-900">
      {/* Back button - minimal padding */}
      <div className="px-6 py-3 border-b border-gray-200 dark:border-gray-700">
        <Link
          href={filterPageHref('/', filterQuery)}
          className="inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400 hover:underline text-sm font-medium"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
          Back to concerts
        </Link>
      </div>

      {/* Main content: as tall as it needs to be, the page scrolls */}
      <div className="mx-auto max-w-6xl px-4 py-4 lg:px-8 lg:py-10">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl">
          {/* Horizontal layout: image left, content right */}
          <div className="flex flex-col lg:flex-row gap-4 lg:gap-6 p-4 sm:p-6">
            {/* Concert Image - poster aspect ratio (728x911 ≈ 4:5) */}
            {concert.imageUrl && (
              <div className="w-full lg:w-[28%] lg:flex-none h-64 lg:h-auto lg:aspect-[4/5] lg:self-start relative bg-gray-900 rounded-lg overflow-hidden">
                <Image
                  src={concert.imageUrl}
                  alt={concert.eventName}
                  fill
                  className="object-contain"
                  priority
                />
              </div>
            )}
            <ArtistPhoto standIn={concert.standIn} sizes="(min-width: 1024px) 320px, 100vw" className="h-44 w-full rounded-lg lg:aspect-square lg:h-auto lg:w-[28%] lg:flex-none lg:self-start" />

            <div className="min-w-0 flex-1 break-words">
            {/* Header: Title + Action Buttons */}
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 mb-4 pb-4 border-b border-gray-200 dark:border-gray-700">
              <div className="min-w-0 flex-1 basis-64">
                <h1 className="text-3xl font-bold mb-2">{concert.eventName}</h1>
                {concert.isPrivate && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 rounded text-xs font-medium">
                    <Lock aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
                    Hidden from friends
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <StatusButtons
                  status={concert.status}
                  onChange={setStatus}
                  concert={concert.eventName}
                  disabled={isSaving}
                />
                <button
                  onClick={togglePrivacy}
                  disabled={isSaving}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    concert.isPrivate
                      ? 'bg-purple-500 dark:bg-purple-600 text-white hover:bg-purple-600 dark:hover:bg-purple-700'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  } disabled:opacity-50`}
                  title={concert.isPrivate ? 'Hidden from friends on map' : 'Visible to friends on map'}
                  aria-label="Hide from friends"
                  aria-pressed={concert.isPrivate}
                >
                  {concert.isPrivate ? <Lock aria-hidden="true" className="h-4 w-4 flex-none" /> : <Users aria-hidden="true" className="h-4 w-4 flex-none" />}
                </button>
                {markError && (
                  <p role="alert" className="basis-full text-right text-sm text-red-600 dark:text-red-400">Couldn&apos;t save. Try again.</p>
                )}
              </div>
            </div>

            <DelistedNotice concert={concert} past={!isUpcoming(concert, today)} className="mb-4" />
            {onlyMarked(concert) && isUpcoming(concert, today) && <OnlyMarkedNotice className="mb-4" />}
            {isUpcoming(concert, today) && <PlanButtons concert={concert} className="mb-6 max-w-md" />}
            <InTrips trips={concert.trips} className="-mt-3 mb-3" />

            {/* Two-column grid for event details */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-4 mb-6">
              {/* Left Column */}
              <div className="space-y-4">
                {/* Your Artists */}
                {yourArtists.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Your Artists</div>
                    <div className="flex flex-wrap gap-2">
                      {yourArtists.map((ac) => (
                        <Link
                          key={ac.id}
                          href={`/artists/${ac.artistId}`}
                          className={`inline-block px-3 py-1 rounded-full text-sm font-semibold transition-colors ${
                            ac.isPrimary
                              ? 'bg-blue-600 text-white hover:bg-blue-700'
                              : 'bg-blue-100 dark:bg-blue-900 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-800'
                          }`}
                        >
                          {ac.artist.name}
                        </Link>
                      ))}
                    </div>
                  </div>
                )}

                {/* Date */}
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Date</div>
                  <div className="text-gray-900 dark:text-gray-100">
                    <DateLink dateStart={concert.dateStart}>{format(startDate, 'EEEE, MMMM dd, yyyy')}</DateLink>
                    {!isSameDay && (
                      <>
                        <br />
                        <span className="text-sm text-gray-600 dark:text-gray-400">to {format(endDate, 'EEEE, MMMM dd, yyyy')}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Performers */}
                {concert.performers.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Performers</div>
                    <Lineup names={concert.performers} artists={concert.artists} />
                  </div>
                )}
              </div>

              {/* Right Column */}
              <div className="space-y-4">
                {/* Location */}
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Location</div>
                  <div className="text-gray-900 dark:text-gray-100">
                    <PlaceLinks concert={concert} />
                    <DistanceFromHome concert={concert} className="mt-1 block text-sm" />
                  </div>
                </div>

                {/* Flight */}
                {hasFlightDetails(concert.flights) && (
                  <div>
                    <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Flight</div>
                    <div className="text-gray-900 dark:text-gray-100">
                      <FlightDetails flights={concert.flights} concert={concert} />
                    </div>
                  </div>
                )}

                {/* Organizer */}
                {concert.organizer && (
                  <div>
                    <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Organizer</div>
                    <div className="text-gray-900 dark:text-gray-100">
                      {concert.organizerUrl ? (
                        <a
                          href={concert.organizerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          {concert.organizer}
                        </a>
                      ) : (
                        concert.organizer
                      )}
                    </div>
                  </div>
                )}

                {/* Tickets & Event Link */}
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2">Tickets & Info</div>
                  <div className="flex flex-wrap gap-2">
                    {concert.ticketLinks.map((link) => (
                      <a
                        key={link.url}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
                      >
                        <Ticket aria-hidden="true" className="h-4 w-4 flex-none" />
                        {link.label}
                      </a>
                    ))}
                    {concert.eventPages.map(({ url, site }) => (
                      <a
                        key={url}
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-gray-700 dark:bg-gray-600 text-white rounded-lg hover:bg-gray-800 dark:hover:bg-gray-700 transition-colors font-medium"
                      >
                        <ExternalLink aria-hidden="true" className="h-4 w-4 flex-none" />
                        Event page · {site}
                      </a>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <TripCard
              key={concert.id}
              concert={concert}
              today={today}
              heading="h2"
              headingClass="mb-2 text-lg font-semibold"
              className="mb-6 border-t border-gray-200 pt-6 dark:border-gray-700"
            />

            <ConcertSongs
              concertId={concert.id}
              heading="h2"
              headingClass="text-lg font-semibold"
              className="mb-6 border-t border-gray-200 pt-6 dark:border-gray-700"
            />

            {/* Personal Notes */}
            <div>
              <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3">Personal Notes</div>
              {isEditing ? (
                <div>
                  <textarea
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    className="w-full p-2.5 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white mb-2.5"
                    rows={3}
                    placeholder="Add your personal notes about this concert..."
                    aria-label="Personal notes"
                  />
                  {saveError && (
                    <p role="alert" className="text-sm text-red-600 dark:text-red-400 mb-2.5">{saveError}</p>
                  )}
                  <div className="flex gap-2">
                    <button
                      onClick={saveNotes}
                      disabled={isSaving}
                      className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 font-medium"
                    >
                      {isSaving ? <Busy>Saving…</Busy> : 'Save'}
                    </button>
                    <button
                      onClick={() => {
                        setIsEditing(false);
                        setSaveError(null);
                        setEditNotes(concert.notes || '');
                      }}
                      className="px-4 py-2 text-sm bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  {concert.notes ? (
                    <p className="text-gray-600 dark:text-gray-400 mb-2.5 whitespace-pre-wrap">
                      {concert.notes}
                    </p>
                  ) : (
                    <p className="text-gray-600 dark:text-gray-400 mb-2.5 italic">
                      No notes yet
                    </p>
                  )}
                  <button
                    onClick={() => setIsEditing(true)}
                    className="text-sm text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    {concert.notes ? 'Edit Notes' : 'Add Notes'}
                  </button>
                </div>
              )}
            </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
