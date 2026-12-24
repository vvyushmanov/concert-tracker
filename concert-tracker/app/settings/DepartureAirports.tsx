'use client';

/**
 * The airports the user departs from (#39), under the home city. Suggested from
 * the city until the user changes them; every change is saved at once.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { Departure } from '@/lib/distance';

const MAX = 4;

/** "Lisbon (LIS)", and the airport's own name where it says more than the city. */
const label = (a: Departure) => `${a.city || a.name} (${a.code})`;
const extra = (a: Departure) => (a.city && !a.name.includes(a.city) ? `${a.name}, ${a.country}` : a.country);

export default function DepartureAirports({
  departures,
  suggested,
  disabled,
  onChange,
}: {
  departures: Departure[];
  suggested: boolean;
  disabled: boolean;
  /** Save these codes; null: back to the suggested ones. */
  onChange: (codes: string[] | null, done: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Departure[] | null>(null);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const codes = departures.map((d) => d.code);

  // Our own list answers at once: no search button, only a short wait while typing.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/settings/home/airports?q=${encodeURIComponent(q)}`, { signal: abort.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then(setFound)
        .catch(() => {
          if (!abort.signal.aborted) setFailed(true);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);

  /** What is in the box; what was found stays until the next answer, or until too little is left to ask with. */
  const type = (value: string) => {
    setQuery(value);
    setFailed(false);
    if (value.trim().length < 2) setFound(null);
  };

  const add = (a: Departure) => {
    type('');
    inputRef.current?.focus();
    onChange([...codes, a.code], `Added: ${label(a)}.`);
  };
  const remove = (a: Departure) => {
    inputRef.current?.focus();
    onChange(codes.filter((c) => c !== a.code), `Removed: ${label(a)}.`);
  };
  const choices = found?.filter((a) => !codes.includes(a.code));

  return (
    <div className="mt-5 border-t border-gray-200 pt-5 dark:border-gray-700">
      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">You fly from</h3>
      <p className="mt-0.5 text-sm text-gray-600 dark:text-gray-400">
        {departures.length === 0
          ? 'No airport found near your home city. Add the one you use.'
          : `${suggested ? 'Suggested from your home city: add or remove airports. ' : ''}Concerts show the round trip from any of them with the best mix of price and time, for one person.`}
      </p>
      <ul className="mt-2 flex flex-wrap gap-2" aria-label="Departure airports">
        {departures.map((a) => (
          <li key={a.code} className="inline-flex items-center rounded-md border border-gray-300 pl-3 text-sm font-medium dark:border-gray-600">
            <span title={a.name}>{label(a)}</span>
            {departures.length > 1 ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => remove(a)}
                aria-label={`Remove ${label(a)}`}
                className="ml-1 inline-flex h-11 w-10 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 disabled:opacity-60 dark:text-gray-400 dark:hover:bg-gray-700"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            ) : (
              <span className="h-11 w-3" />
            )}
          </li>
        ))}
      </ul>

      {departures.length < MAX ? (
        <>
          <label htmlFor="add-airport" className="mt-3 block text-sm font-semibold text-gray-700 dark:text-gray-300">
            Add an airport
          </label>
          <input
            ref={inputRef}
            id="add-airport"
            type="text"
            value={query}
            maxLength={100}
            autoComplete="off"
            aria-describedby={listId}
            onChange={(e) => type(e.target.value)}
            placeholder="City or code, like LIS"
            className="mt-1.5 min-h-[44px] w-full sm:max-w-sm px-3 border border-gray-300 bg-white rounded-md text-base text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:placeholder:text-gray-300"
          />
        </>
      ) : (
        <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">Four airports at most: remove one to add another.</p>
      )}
      <div id={listId}>
        {failed && <p className="mt-2 text-sm text-red-700 dark:text-red-400">Couldn&apos;t search. Try again.</p>}
        {choices?.length === 0 && <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">No other airport found by that name.</p>}
        {choices && choices.length > 0 && departures.length < MAX && (
          <ul className="mt-2 divide-y divide-gray-200 border border-gray-200 rounded-md sm:max-w-sm dark:divide-gray-700 dark:border-gray-700" aria-label="Airports found">
            {choices.map((a) => (
              <li key={a.code}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => add(a)}
                  className="flex w-full min-h-[44px] items-baseline justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-blue-50 focus-visible:bg-blue-50 disabled:opacity-60 dark:hover:bg-blue-950 dark:focus-visible:bg-blue-950"
                >
                  <span className="font-medium">{label(a)}</span>
                  <span className="truncate text-gray-600 dark:text-gray-400">{extra(a)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!suggested && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange(null, 'Back to the suggested airports.')}
          className="mt-2 min-h-[44px] text-sm font-medium text-blue-700 underline hover:no-underline disabled:opacity-60 dark:text-blue-400"
        >
          Use the suggested airports
        </button>
      )}
      <p className="mt-3 text-xs text-gray-600 dark:text-gray-400">
        <b className="font-semibold">€140</b> is on sale for the concert&apos;s days, <b className="font-semibold">~€140</b> was seen lately and may have
        changed, <b className="font-semibold">from €140</b> is for other days.
      </p>
    </div>
  );
}
