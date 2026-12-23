'use client';

/** Artists the user plays a lot on Spotify and doesn't follow, with concerts in their countries (#243, lib/hints.ts). */
import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { CalendarDays, Check, Headphones, MicVocal, Plus } from 'lucide-react';
import { concertDay } from '@/lib/concertDates';
import type { Hint } from '@/lib/hints';
import { answeredHints, seenHints } from '../hintAnswers';

/** How many are shown at first, as the user's own artists are below. On a phone all of them are in one row, to swipe through. */
const FIRST = 3;
type Answer = 'followed' | 'dismissed';

const button = 'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-medium disabled:opacity-60';
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';
const send = (url: string, method: string, body: object) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.ok, () => false);

/** `leastPlays`: with fewer they are here because Spotify counts them among the user's top artists. */
export default function Hints({ hints: loaded, leastPlays }: { hints: Hint[]; leastPlays: number }) {
  const router = useRouter();
  // As the page began with them: whoever is followed stays in their place, so that nothing jumps under the finger.
  const [hints] = useState(() => loaded.filter((h) => !answeredHints.has(h.artistId)));
  const [all, setAll] = useState(false);
  const [answers, setAnswers] = useState<ReadonlyMap<number, Answer>>(new Map());
  const [busy, setBusy] = useState<number | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const seen = hints.filter((h) => h.isNew && !seenHints.has(h.artistId)).map((h) => h.artistId);
    for (const id of seen) seenHints.add(id);
    if (seen.length > 0) void send('/api/hints', 'PATCH', { seen });
  }, [hints]);

  if (hints.length === 0) return null;

  const answer = async (artistId: number, to: Answer | null) => {
    setBusy(artistId);
    setFailed(null);
    const ok = to === 'followed' ? await send('/api/user-artists', 'POST', { artistId }) : await send('/api/hints', 'PATCH', { artistId, dismissed: to === 'dismissed' });
    setBusy(null);
    if (!ok) return setFailed(artistId);
    // The pressed button goes away: the focus stays with the artist.
    list.current?.querySelector<HTMLElement>(`[data-artist="${artistId}"]`)?.focus();
    if (to) answeredHints.add(artistId);
    else answeredHints.delete(artistId);
    setAnswers((old) => {
      const now = new Map(old);
      if (to) now.set(artistId, to);
      else now.delete(artistId);
      return now;
    });
    if (to === 'followed') router.refresh(); // the list below has them now
  };

  return (
    <section id="hints" aria-labelledby="hints-title" className="mb-6 scroll-mt-16 rounded-lg bg-white p-6 shadow-md dark:bg-gray-800">
      <h2 id="hints-title" className="text-lg font-semibold">You play them, but don&apos;t follow them</h2>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        {hints.length === 1 ? 'An artist from your Spotify with concerts' : `${hints.length} artists from your Spotify with concerts`} in your countries.
      </p>
      <ul ref={list} className="-mx-6 mt-4 flex snap-x scroll-px-6 gap-3 overflow-x-auto px-6 pb-1 md:mx-0 md:grid md:grid-cols-2 md:overflow-visible md:p-0 lg:grid-cols-3">
        {hints.map((hint, i) => {
          const { artistId, name, imageUrl, plays, concerts, next } = hint;
          const said = answers.get(artistId);
          return (
            <li key={artistId} data-artist={artistId} tabIndex={-1} aria-label={name} className={`flex w-[92%] flex-none snap-start flex-col gap-3 rounded-lg border border-gray-200 p-4 only:w-full dark:border-gray-700 md:w-auto ${i >= FIRST && !all ? 'md:hidden' : ''}`}>
              <div className="flex gap-3">
                {imageUrl ? (
                  <Image src={imageUrl} alt="" width={64} height={64} className="h-12 w-12 flex-none md:h-16 md:w-16 rounded-md object-cover" />
                ) : (
                  <span className="flex h-12 w-12 flex-none items-center justify-center rounded-md bg-gray-100 md:h-16 md:w-16 dark:bg-gray-700">
                    <MicVocal aria-hidden="true" className="h-6 w-6 text-gray-500 dark:text-gray-400" />
                  </span>
                )}
                <div className="min-w-0 text-sm">
                  <h3 className="break-words font-head text-lg font-bold leading-tight">{name}</h3>
                  <p className="mt-1 flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                    <Headphones aria-hidden="true" className="h-4 w-4 flex-none" />
                    {plays >= leastPlays ? `${plays.toLocaleString('en-US')} plays in 12 months` : 'One of your top artists on Spotify'}
                  </p>
                  <p className="mt-1 flex items-start gap-1.5 text-gray-600 dark:text-gray-400">
                    <CalendarDays aria-hidden="true" className="mt-0.5 h-4 w-4 flex-none" />
                    <span>
                      <Link href={`/concerts/${next.id}`} className={link}>{format(concertDay(next.dateStart), 'd MMM yyyy')}, {next.city}, {next.country}</Link>
                      {concerts > 1 && <> <span className="whitespace-nowrap">and {concerts - 1} more</span></>}
                    </span>
                  </p>
                </div>
              </div>
              {/* As tall with an answer as with the question */}
              <div role="status" className="mt-auto flex min-h-[44px] flex-wrap items-center gap-2 text-sm empty:hidden">
                {said === 'followed' && (
                  <>
                    <Check aria-hidden="true" className="h-4 w-4 flex-none text-green-700 dark:text-green-400" />
                    <span>Following</span>
                    <Link href={`/artists/${artistId}`} className={`${link} inline-flex min-h-[44px] items-center`}>Their concerts</Link>
                  </>
                )}
                {said === 'dismissed' && (
                  <>
                    <span className="text-gray-600 dark:text-gray-400">Not suggested again.</span>
                    <button type="button" disabled={busy === artistId} onClick={() => answer(artistId, null)} className={`${link} min-h-[44px] font-medium`}>Undo</button>
                  </>
                )}
              </div>
              {!said && (
                <div className="mt-auto flex gap-2">
                  <button type="button" aria-label={`Follow ${name}`} disabled={busy === artistId} onClick={() => answer(artistId, 'followed')} className={`${button} max-md:flex-1 max-md:px-2 bg-blue-700 text-white hover:bg-blue-800`}>
                    <Plus aria-hidden="true" className="h-4 w-4 flex-none" />
                    Follow
                  </button>
                  <button type="button" aria-label={`Not interested in ${name}`} disabled={busy === artistId} onClick={() => answer(artistId, 'dismissed')} className={`${button} whitespace-nowrap max-md:flex-1 max-md:px-2 border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700`}>
                    Not interested
                  </button>
                </div>
              )}
              {failed === artistId && <p role="alert" className="text-sm text-red-700 dark:text-red-400">That didn&apos;t work. Try again.</p>}
            </li>
          );
        })}
      </ul>
      {!all && hints.length > FIRST && (
        <button type="button" onClick={() => setAll(true)} className={`${button} mt-3 border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700 max-md:hidden`}>
          Show {hints.length - FIRST} more
        </button>
      )}
    </section>
  );
}
