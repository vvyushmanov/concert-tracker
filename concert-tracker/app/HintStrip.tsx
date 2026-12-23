'use client';

/** Over the concerts: artists the user plays a lot on Spotify and doesn't follow are coming (#243). Until they have seen who, or close it. */
import { useState } from 'react';
import Link from 'next/link';
import { Headphones, X } from 'lucide-react';
import { seenHints } from './hintAnswers';

/** How many are named. */
const NAMED = 2;

export default function HintStrip({ hints: loaded }: { hints: { artistId: number; name: string }[] }) {
  const [, setClosed] = useState(false);
  const hints = loaded.filter((h) => !seenHints.has(h.artistId));
  if (hints.length === 0) return null;
  const names = hints.slice(0, NAMED).map((h) => h.name);
  const more = hints.length - names.length;
  const one = hints.length === 1;

  const close = () => {
    for (const h of hints) seenHints.add(h.artistId);
    setClosed(true);
    // Not saved: it is there again the next time the app is opened.
    void fetch('/api/hints', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seen: hints.map((h) => h.artistId) }) }).catch(() => {});
  };

  return (
    <section aria-label="Artists you play" className="mb-3 flex items-start gap-3 rounded-lg border border-blue-200 bg-blue-50 py-1 pl-4 pr-1 text-sm text-gray-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-gray-100">
      <Headphones aria-hidden="true" className="mt-3 h-5 w-5 flex-none text-blue-800 dark:text-blue-300" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 pt-2.5 md:pt-0">
        <p className="mr-auto min-w-0 break-words">
          <b>{more > 0 ? names.join(', ') : names.join(' and ')}</b>{more > 0 && ` and ${more} more`} {one ? 'has' : 'have'} concerts in your countries. You play them on Spotify, but don&apos;t follow them.
        </p>
        <Link href="/artists#hints" className="inline-flex min-h-11 items-center font-semibold text-blue-800 underline underline-offset-[3px] dark:text-blue-300">
          See {one ? 'when' : 'them'}
        </Link>
      </div>
      <button type="button" onClick={close} aria-label="Close" className="flex h-11 w-11 flex-none items-center justify-center rounded-lg text-gray-600 hover:bg-blue-100 dark:text-gray-300 dark:hover:bg-blue-900/50">
        <X aria-hidden="true" className="h-5 w-5" />
      </button>
    </section>
  );
}
