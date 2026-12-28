'use client';

/**
 * Settings: the home city (#38). Concerts show how far they are from it. Every
 * choice here is saved at once.
 */

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Busy, Shapes } from '@/app/components/Waiting';
import DepartureAirports from './DepartureAirports';
import {
  DEFAULT_NEAR_HOURS,
  formatKmForHours,
  NEAR_HOURS_OPTIONS,
  type HomeInfo,
  type Place,
} from '@/lib/distance';

const SEARCH_MESSAGES: Record<string, string> = {
  not_found: 'No city found by that name. Check the spelling, or add the country.',
  paused: 'The city search is taking a break after too many requests. Try again later.',
  busy: 'The city search is busy. Try again in a few seconds.',
  failed: "The city search didn't answer. Try again.",
};

const buttonClass =
  'min-h-[44px] px-4 rounded-md border border-gray-300 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-60 disabled:cursor-not-allowed dark:border-gray-600 dark:text-gray-100 dark:hover:bg-gray-700/50';

/** "4 h (about 2,300 km)" */
const hoursLabel = (h: number) => `${h} h (about ${formatKmForHours(h)})`;

/** `brief`: only the city, for the setup of the first sign-in (#198). `onLoaded`: the section has its full height. */
export default function HomeCitySection({ brief = false, onLoaded }: { brief?: boolean; onLoaded?: () => void }) {
  const router = useRouter();
  const [info, setInfo] = useState<HomeInfo | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [saving, setSaving] = useState(false);
  /** Read out by screen readers, and shown: the result of the last action. */
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  /** The setup goes on by the home city, and Back to a list or a plan shows it with this. The message waits for that: Next.js drops a refresh when one goes back during it. */
  const [refreshing, startRefresh] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  /** The search on screen: the answer to a cancelled one is dropped. */
  const searchId = useRef(0);

  useEffect(() => {
    fetch('/api/settings/home')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setInfo)
      .catch(() => setLoadFailed(true));
  }, []);

  const loaded = info !== null || loadFailed;
  useEffect(() => {
    if (loaded) onLoaded?.();
  }, [loaded, onLoaded]);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  // The pressed button goes away with the form or the city: once the new view
  // is drawn, the focus moves to what took its place.
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (changeRef.current ?? inputRef.current)?.focus();
  });

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searching || query.trim().length < 2) return;
    const id = ++searchId.current;
    setSearching(true);
    setPlaces(null);
    setMessage(null);
    try {
      const r = await fetch(`/api/settings/home/search?q=${encodeURIComponent(query.trim())}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const answer = await r.json();
      if (id !== searchId.current) return;
      if (answer.outcome === 'found' && answer.places.length > 0) {
        setPlaces(answer.places);
        setMessage({ error: false, text: answer.places.length === 1 ? 'One city found. Pick it to save.' : `${answer.places.length} cities found. Pick yours.` });
      } else {
        setMessage({ error: true, text: SEARCH_MESSAGES[answer.outcome] ?? SEARCH_MESSAGES.not_found });
      }
    } catch {
      if (id === searchId.current) setMessage({ error: true, text: SEARCH_MESSAGES.failed });
    } finally {
      if (id === searchId.current) setSearching(false);
    }
  };

  const save = async (change: { home?: Place | null; nearHours?: number; departures?: string[] | null }, done: string) => {
    setSaving(true);
    setMessage(null);
    try {
      const r = await fetch('/api/settings/home', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setInfo(await r.json());
      setMessage({ error: false, text: done });
      if (change.home !== undefined) {
        refocus.current = true;
        setEditing(false);
        setPlaces(null);
        setQuery('');
      }
      startRefresh(() => router.refresh());
    } catch {
      setMessage({ error: true, text: "Couldn't save. Try again." });
    } finally {
      setSaving(false);
    }
  };

  const home = info?.home ?? null;
  const showSearch = info !== null && (editing || !home);

  return (
    <section aria-labelledby="home-city-title" className="mb-6 bg-white rounded-lg shadow-md p-6 text-gray-900 dark:bg-gray-800 dark:text-gray-100">
      <h2 id="home-city-title" className="text-lg font-semibold">
        Home city
      </h2>
      {!brief && <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Concerts show how far they are from here, how long the flight takes and what it costs. Only you see it.</p>}

      {loadFailed && <p className="mt-4 text-sm text-red-700 dark:text-red-400">Couldn&apos;t load your home city. Reload the page.</p>}

      {!loaded && <div className="mt-4"><Shapes className="h-11 sm:max-w-xs">Loading your home city…</Shapes></div>}

      {home && !editing && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <p className="w-full sm:w-auto sm:mr-2 text-base font-semibold">{home.name}</p>
          <button ref={changeRef} type="button" className={buttonClass} disabled={saving} onClick={() => { setMessage(null); setEditing(true); }}>
            Change
          </button>
          <button type="button" className={buttonClass} disabled={saving} onClick={() => save({ home: null }, 'Home city removed.')}>
            Remove
          </button>
        </div>
      )}

      {showSearch && (
        <form onSubmit={search} className="mt-4">
          <label htmlFor="home-city" className="block text-sm font-semibold text-gray-700 dark:text-gray-300">
            City name
          </label>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <input
              ref={inputRef}
              id="home-city"
              type="text"
              value={query}
              maxLength={100}
              autoComplete="address-level2"
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Lisbon, or Paris, Texas"
              className="min-h-[44px] flex-1 basis-52 min-w-0 px-3 border border-gray-300 bg-white rounded-md text-base text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:placeholder:text-gray-300"
            />
            <button
              type="submit"
              disabled={searching || saving || query.trim().length < 2}
              className="min-h-[44px] px-5 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-600 disabled:cursor-not-allowed dark:disabled:bg-gray-700 dark:disabled:text-gray-300"
            >
              {searching ? <Busy>Searching…</Busy> : 'Search'}
            </button>
            {editing && (
              <button
                type="button"
                className={buttonClass}
                onClick={() => {
                  searchId.current++;
                  setSearching(false);
                  setEditing(false);
                  setPlaces(null);
                  setMessage(null);
                  refocus.current = true;
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      <p role="status" className={`text-sm ${message ? 'mt-3' : ''} ${message?.error ? 'text-red-700 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'}`}>
        {!refreshing && message?.text}
      </p>

      {showSearch && places && (
        <ul className="mt-3 divide-y divide-gray-200 border border-gray-200 rounded-md dark:divide-gray-700 dark:border-gray-700" aria-label="Cities found">
          {places.map((p) => (
            <li key={`${p.lat},${p.lon}`}>
              <button
                type="button"
                disabled={saving}
                onClick={() => save({ home: p }, `Saved: ${p.name}.`)}
                className="flex items-center justify-between gap-3 w-full min-h-[44px] px-3 py-2 text-left text-sm hover:bg-blue-50 focus-visible:bg-blue-50 disabled:opacity-60 dark:hover:bg-blue-950 dark:focus-visible:bg-blue-950"
              >
                {p.name}
                <svg aria-hidden="true" viewBox="0 0 24 24" className="w-4 h-4 flex-none text-gray-500 dark:text-gray-400" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}

      {home && info && !editing && !brief && (
        <DepartureAirports departures={info.departures} suggested={info.departuresSuggested} disabled={saving} onChange={(codes, done) => save({ departures: codes }, done)} />
      )}

      {home && info && !brief && (
        <div className="mt-5 border-t border-gray-200 pt-5 dark:border-gray-700">
          <label htmlFor="near-hours" className="block text-sm font-semibold text-gray-700 dark:text-gray-300">
            &ldquo;Closer to home&rdquo; means a flight of up to
          </label>
          <select
            id="near-hours"
            value={info.nearHours ?? DEFAULT_NEAR_HOURS}
            disabled={saving}
            onChange={(e) => save({ nearHours: Number(e.target.value) }, 'Saved.')}
            className="mt-1.5 min-h-[44px] w-full sm:w-auto px-3 border border-gray-300 rounded-md bg-white text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
          >
            {NEAR_HOURS_OPTIONS.map((h) => (
              <option key={h} value={h}>
                {hoursLabel(h)}
              </option>
            ))}
          </select>
          <p className="mt-1.5 text-xs text-gray-600 dark:text-gray-400">The real flight counts where one is known, waits included, or the train if that is quicker. Elsewhere the time is worked out from the distance. Saved as soon as you choose.</p>
        </div>
      )}
    </section>
  );
}
