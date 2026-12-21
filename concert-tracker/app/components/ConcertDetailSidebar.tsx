'use client';

import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { format } from 'date-fns';
import { concertDay, isSingleDay } from '@/lib/concertDates';
import type { TicketLink } from '@/lib/ticketLinks';

interface Concert {
  id: number;
  eventName: string;
  eventUrl: string;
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
  organizer: string | null;
  organizerUrl: string | null;
  ticketLinks: TicketLink[];
  interested: boolean;
  notes: string | null;
  isPrivate: boolean;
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
    };
  }[];
}

/** The user's state on a concert, sent to the list after every successful PATCH. */
export interface ConcertUserState {
  id: number;
  interested: boolean;
  notes: string | null;
  isPrivate: boolean;
  /** performance.now() when the request that read this state was sent. */
  readAt: number;
}

interface ConcertDetailSidebarProps {
  concertId: number | null;
  onClose: () => void;
  /** Called after a successful save, so the list can show the change at once. */
  onUpdated?: (state: ConcertUserState) => void;
  /** The list's "Interested" for this concert: a star set in the list shows here too. */
  interested?: boolean;
  /** Saves the star through the list, so list and panel share one queue. */
  onToggleInterested?: (concert: { id: number; interested: boolean }) => void;
  /** A failed star save from the list, shown here too (the panel covers the list on phones). */
  starError?: string | null;
}

export default function ConcertDetailSidebar({
  concertId,
  onClose,
  onUpdated,
  interested,
  onToggleInterested,
  starError,
}: ConcertDetailSidebarProps) {
  const [concert, setConcert] = useState<Concert | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editNotes, setEditNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showImageModal, setShowImageModal] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const imageButtonRef = useRef<HTMLButtonElement>(null);
  const closeImageButtonRef = useRef<HTMLButtonElement>(null);
  const showImageModalRef = useRef(false);
  showImageModalRef.current = showImageModal;
  // The concert on screen now: a save that finishes after the user moved on
  // must not touch the panel (it still updates the list).
  const activeIdRef = useRef(concertId);
  activeIdRef.current = concertId;

  const closeImage = () => {
    setShowImageModal(false);
    requestAnimationFrame(() => imageButtonRef.current?.focus());
  };

  // Focus the poster's close button when it opens.
  useEffect(() => {
    if (showImageModal) closeImageButtonRef.current?.focus();
  }, [showImageModal]);

  useEffect(() => {
    // Reset on every change, so a previous concert never shows under a new id.
    setConcert(null);
    setIsEditing(false);
    setSaveError(null);
    setLoadError(null);
    setIsSaving(false);
    setShowImageModal(false);
    if (!concertId) return;

    // Abort the previous request: a slow response for the concert clicked
    // before must not land after the one for the concert clicked now.
    const controller = new AbortController();
    setLoading(true);
    (async () => {
      try {
        const readAt = performance.now();
        const response = await fetch(`/api/concerts/${concertId}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (controller.signal.aborted) return;
        setConcert(data);
        setEditNotes(data.notes || '');
        // The list may hold an older state (changed in another tab, say).
        onUpdatedRef.current?.({
          id: data.id,
          interested: data.interested,
          notes: data.notes,
          isPrivate: data.isPrivate,
          readAt,
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error('Failed to load concert:', err);
        setLoadError("Couldn't load this concert.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [concertId]);

  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  // Move focus into the panel when it opens or shows another concert.
  useEffect(() => {
    if (concertId) closeButtonRef.current?.focus();
  }, [concertId]);

  // Esc closes the image first, then the panel.
  useEffect(() => {
    if (!concertId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showImageModalRef.current) {
        closeImage();
      } else {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [concertId, onClose]);

  /**
   * PATCH the user's state; on success, tell the list and, if this concert is
   * still on screen, update the panel. Returns true when the panel was updated.
   */
  const patch = async (body: Partial<Pick<ConcertUserState, 'interested' | 'notes' | 'isPrivate'>>) => {
    if (!concert) return false;
    const id = concert.id;
    setIsSaving(true);
    setSaveError(null);
    const readAt = performance.now();
    try {
      const response = await fetch(`/api/concerts/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const updated = await response.json();
      onUpdated?.({
        id: updated.id,
        interested: updated.interested,
        notes: updated.notes,
        isPrivate: updated.isPrivate,
        readAt,
      });
      if (activeIdRef.current !== id) return false;
      setConcert(updated);
      return true;
    } catch (err) {
      console.error('Failed to save:', err);
      if (activeIdRef.current === id) setSaveError("Couldn't save. Try again.");
      return false;
    } finally {
      if (activeIdRef.current === id) setIsSaving(false);
    }
  };

  // The star the list shows wins: the list owns the star's saving.
  const isInterested = onToggleInterested && interested !== undefined ? interested : !!concert?.interested;
  const toggleInterested = () => {
    if (!concert) return;
    if (onToggleInterested && interested !== undefined) {
      onToggleInterested({ id: concert.id, interested: isInterested });
    } else {
      patch({ interested: !concert.interested });
    }
  };
  const togglePrivacy = () => patch({ isPrivate: !concert?.isPrivate });
  const saveNotes = async () => {
    if (await patch({ notes: editNotes.trim() || null })) setIsEditing(false);
  };

  if (!concertId) return null;

  const startDate = concert ? concertDay(concert.dateStart) : null;
  const endDate = concert ? concertDay(concert.dateEnd) : null;
  const isSameDay = concert ? isSingleDay(concert) : true;

  return (
    <>
      {/* Side-panel with slide animation - no backdrop */}
      <div
        role="dialog"
        aria-labelledby="concert-panel-title"
        className={`bg-white dark:bg-gray-800 shadow-2xl overflow-y-auto transition-all duration-300 ease-out border-l border-gray-200 dark:border-gray-700 ${
          concertId ? 'translate-x-0' : 'translate-x-full'
        }`}
        style={{ 
          position: 'fixed',
          top: 0,
          right: 0,
          bottom: 0,
          width: typeof window !== 'undefined' && window.innerWidth < 768 ? '100%' : (typeof window !== 'undefined' && window.innerWidth < 1024 ? '500px' : '600px'),
          zIndex: 1000
        }}
      >
        {/* Close button - inside panel header */}
        <div className="sticky top-0 z-10 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-4 flex items-center justify-between">
          <div className="text-lg font-semibold text-gray-900 dark:text-gray-100">Concert details</div>
          <button
            ref={closeButtonRef}
            onClick={onClose}
            className="bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200 rounded-full p-2 hover:bg-gray-200 dark:hover:bg-gray-600 transition-all duration-200 group"
            aria-label="Close concert details"
            title="Close (Esc)"
          >
            <svg className="w-5 h-5 group-hover:rotate-90 transition-transform duration-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content area */}
        {loading ? (
          <div className="flex flex-col items-center justify-center min-h-[calc(100vh-5rem)] gap-4">
            <div className="relative w-16 h-16">
              <div className="absolute inset-0 border-4 border-gray-200 dark:border-gray-700 rounded-full"></div>
              <div className="absolute inset-0 border-4 border-blue-600 dark:border-blue-500 rounded-full border-t-transparent animate-spin"></div>
            </div>
            <div className="text-lg font-medium text-gray-600 dark:text-gray-400">Loading concert details...</div>
          </div>
        ) : loadError ? (
          <p role="alert" className="p-6 text-red-600 dark:text-red-400">{loadError}</p>
        ) : concert ? (
          <div className="p-6">
            {/* Concert Image */}
            {concert.imageUrl && (
              <button
                type="button"
                ref={imageButtonRef}
                aria-label="Enlarge the poster"
                className="block w-full h-56 relative bg-gray-900 rounded-lg overflow-hidden mb-6 cursor-pointer group focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                onClick={() => setShowImageModal(true)}
              >
                <Image
                  src={concert.imageUrl}
                  alt={concert.eventName}
                  fill
                  className="object-cover transition-transform duration-300 group-hover:scale-105"
                  priority
                />
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors duration-300 flex items-center justify-center">
                  <div className="opacity-0 group-hover:opacity-100 transition-opacity duration-300 bg-white/90 dark:bg-gray-800/90 rounded-full p-3">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0zM10 7v3m0 0v3m0-3h3m-3 0H7" />
                    </svg>
                  </div>
                </div>
              </button>
            )}

            {/* Header: Title + Action Buttons */}
            <div className="flex items-start justify-between gap-4 mb-4 pb-4 border-b border-gray-200 dark:border-gray-700">
              <div className="flex-1 min-w-0">
                <Link href={`/concerts/${concert.id}`} target="_blank" rel="noopener noreferrer" className="hover:text-blue-600 dark:hover:text-blue-400 transition-colors">
                  <h2 id="concert-panel-title" className="text-2xl font-bold mb-2">{concert.eventName}</h2>
                </Link>
                {concert.isPrivate && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 rounded text-xs font-medium">
                    <span aria-hidden="true">🔒</span> Hidden from friends
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2 flex-shrink-0">
                <button
                  onClick={toggleInterested}
                  disabled={isSaving}
                  aria-pressed={isInterested}
                  title={isInterested ? 'You marked this concert as interesting. Click to undo.' : 'Mark this concert as interesting'}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isInterested
                      ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-100 ring-1 ring-amber-500 hover:bg-amber-200 dark:hover:bg-amber-900/60'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  } disabled:opacity-50`}
                >
                  <span aria-hidden="true">{isInterested ? '★' : '☆'}</span> Interested
                </button>
                <button
                  onClick={togglePrivacy}
                  disabled={isSaving}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    concert.isPrivate
                      ? 'bg-purple-500 dark:bg-purple-600 text-white hover:bg-purple-600 dark:hover:bg-purple-700'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                  } disabled:opacity-50`}
                  aria-pressed={concert.isPrivate}
                  title={concert.isPrivate ? 'Friends don\'t see this concert on the map. Click to show it.' : 'Friends see this concert on the map. Click to hide it.'}
                >
                  <span aria-hidden="true">{concert.isPrivate ? '🔒' : '🌐'}</span> Hide from friends
                </button>
              </div>
            </div>
            {(saveError || starError) && (
              <p role="alert" className="-mt-2 mb-4 text-sm text-red-600 dark:text-red-400">{saveError || starError}</p>
            )}

            {/* Event Details */}
            <div className="space-y-4 mb-6">
              {/* Your Artists */}
              {concert.artists && concert.artists.length > 0 && (
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2"><span aria-hidden="true">🎸</span> Your Artists</div>
                  <div className="flex flex-wrap gap-2">
                    {concert.artists
                      .filter(ac => ac.artist.followed)
                      .map(ac => (
                        <Link
                          key={ac.id}
                          href={`/artists/${ac.artistId}`}
                          onClick={onClose}
                          className={`inline-block px-3 py-1 rounded-full text-sm font-semibold transition-colors ${
                            ac.isPrimary
                              ? 'bg-blue-600 text-white hover:bg-blue-700'
                              : 'bg-blue-100 dark:bg-blue-900 text-blue-700 dark:text-blue-300 hover:bg-blue-200 dark:hover:bg-blue-800'
                          }`}
                        >
                          {ac.artist.name}
                        </Link>
                      ))
                    }
                  </div>
                </div>
              )}

              {/* Date */}
              <div>
                <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2"><span aria-hidden="true">📅</span> Date</div>
                <div className="text-gray-900 dark:text-gray-100">
                  {startDate && format(startDate, 'EEEE, MMMM dd, yyyy')}
                  {!isSameDay && endDate && (
                    <>
                      <br />
                      <span className="text-sm text-gray-600 dark:text-gray-400">to {format(endDate, 'EEEE, MMMM dd, yyyy')}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Location */}
              <div>
                <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2"><span aria-hidden="true">📍</span> Location</div>
                <div className="text-gray-900 dark:text-gray-100">
                  {concert.venue}
                  <br />
                  <span className="text-sm text-gray-600 dark:text-gray-400">
                    {concert.cityMapping.originalCity}, {concert.countryObj?.name}
                    {concert.postalCode && ` ${concert.postalCode}`}
                  </span>
                </div>
              </div>

              {/* Performers */}
              {concert.performers.length > 0 && (
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2"><span aria-hidden="true">🎤</span> Performers</div>
                  <div className="text-gray-900 dark:text-gray-100">
                    {concert.performers.join(', ')}
                  </div>
                </div>
              )}

              {/* Organizer */}
              {concert.organizer && (
                <div>
                  <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2"><span aria-hidden="true">🎪</span> Organizer</div>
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
                <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-2"><span aria-hidden="true">🎫</span> Tickets & Info</div>
                <div className="flex flex-wrap gap-2">
                  {concert.ticketLinks.map((link) => (
                    <a
                      key={link.url}
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
                    >
                      <span aria-hidden="true">🎫&nbsp;</span>{link.label}
                    </a>
                  ))}
                  <a
                    href={concert.eventUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center px-4 py-2 text-sm bg-gray-700 dark:bg-gray-600 text-white rounded-lg hover:bg-gray-800 dark:hover:bg-gray-700 transition-colors font-medium"
                  >
                    <span aria-hidden="true">🔗</span> Event Details
                  </a>
                </div>
              </div>
            </div>

            {/* Personal Notes */}
            <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
              <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-3"><span aria-hidden="true">📝</span> Personal Notes</div>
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
                  <div className="flex gap-2">
                    <button
                      onClick={saveNotes}
                      disabled={isSaving}
                      className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 font-medium"
                    >
                      {isSaving ? 'Saving...' : 'Save'}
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
                    <p className="text-gray-400 dark:text-gray-500 mb-2.5 italic">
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
        ) : null}
      </div>

      {/* Image Modal/Lightbox */}
      {showImageModal && concert?.imageUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Poster: ${concert.eventName}`}
          className="bg-black/90 backdrop-blur-sm flex items-center justify-center animate-in fade-in duration-200"
          style={{ 
            position: 'fixed',
            inset: 0,
            margin: 0,
            padding: '1rem',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 10000 
          }}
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
            onClick={(e) => {
              e.stopPropagation();
              closeImage();
            }}
            className="absolute top-4 right-4 bg-white/10 hover:bg-white/20 text-white rounded-full p-3 transition-all duration-200 group"
            aria-label="Close image"
          >
            <svg className="w-6 h-6 group-hover:rotate-90 transition-transform duration-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          <div className="relative max-w-5xl max-h-[90vh] w-full h-full" onClick={(e) => e.stopPropagation()}>
            <Image
              src={concert.imageUrl}
              alt={concert.eventName}
              fill
              className="object-contain"
              priority
            />
          </div>
        </div>
      )}
    </>
  );
}
