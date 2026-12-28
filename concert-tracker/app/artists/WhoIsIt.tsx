'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Plus } from 'lucide-react';
import Waiting from '@/app/components/Waiting';
import type { Choice, LookedUp } from '@/lib/artistLookup';

/** What was typed, and which one of that name: theirs, or none of them. */
export type NewArtist = { name: string; mbid?: string; noneOfThese?: true };
const ENOUGH_MS = 20_000;
const add = 'inline-flex min-h-[36px] flex-none items-center gap-1.5 rounded-full px-3.5 text-sm text-white disabled:opacity-60';
const plain = 'min-h-[36px] flex-none rounded-full bg-gray-200 px-3.5 text-sm hover:bg-gray-300 disabled:opacity-60 dark:bg-gray-700 dark:hover:bg-gray-600';

/**
 * The end of the list of artists we have: somebody new, by the name that was typed (#350). MusicBrainz says who that is:
 * the only one of that name is followed at once, of several the user chooses. `key` it by the name.
 */
export default function WhoIsIt({ typed, isBusy, onFollow }: { typed: string; isBusy: boolean; onFollow: (who: NewArtist) => void }) {
  const [asked, setAsked] = useState<'no' | 'yes' | LookedUp>('no');
  const isHere = useRef(true);
  useEffect(() => { isHere.current = true; return () => { isHere.current = false; }; }, []);

  async function lookUp() {
    setAsked('yes');
    const found: LookedUp = await fetch(`/api/artists/lookup?name=${encodeURIComponent(typed)}`, { signal: AbortSignal.timeout(ENOUGH_MS) })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status))).catch(() => ({ isBusy: true, isSure: false, choices: [] }));
    if (!isHere.current) return; // something else has been typed
    setAsked(found);
    if (found.isSure && !found.choices[0].following) onFollow({ name: typed, mbid: found.choices[0].mbid });
  }

  const row = 'flex items-center justify-between gap-3 bg-gray-50 px-4 py-2 dark:bg-gray-900/40';
  const soft = 'min-w-0 break-words text-sm text-gray-600 dark:text-gray-400';
  if (asked === 'no' || asked === 'yes') {
    return (
      <div className={row}>
        <span role="status" className={soft}>{asked === 'yes' ? <Waiting isSaid={false}>Looking “{typed}” up…</Waiting> : `Add new artist “${typed}”`}</span>
        <button onClick={lookUp} disabled={isBusy || asked === 'yes'} className={`${add} bg-green-700 hover:bg-green-800`}>
          <Plus aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
          Add &amp; follow
        </button>
      </div>
    );
  }
  const { choices } = asked;
  const asTyped = (label: string) => <button onClick={() => onFollow({ name: typed, ...(choices.length > 0 && { noneOfThese: true }) })} disabled={isBusy} className={plain}>{label}</button>;
  if (choices.length === 0) {
    return (
      <div className={`${row} flex-wrap`}>
        <span role="status" className={soft}>
          {asked.isBusy ? `“${typed}” couldn’t be looked up just now.` : `Nobody is known by the name “${typed}”. Is it spelled right?`}
        </span>
        <span className="flex flex-wrap gap-2">
          {asked.isBusy && <button onClick={lookUp} disabled={isBusy} className={plain}>Try again</button>}
          {asTyped('Add it anyway')}
        </span>
      </div>
    );
  }
  return (
    <div role="group" aria-label="Which one do you mean?" className="bg-gray-50 dark:bg-gray-900/40">
      <p role="status" className="px-4 pt-3 text-sm font-medium">{choices.length > 1 ? 'Which one do you mean?' : 'Is it this one?'}</p>
      {choices.map((c) => <One key={c.mbid} choice={c} isBusy={isBusy} onFollow={() => onFollow({ name: typed, mbid: c.mbid })} />)}
      <div className="flex items-center justify-between gap-3 px-4 py-2">
        <span className={soft}>None of these</span>
        {asTyped(`Add “${typed}”`)}
      </div>
    </div>
  );
}

function One({ choice: { name, about, following }, isBusy, onFollow }: { choice: Choice; isBusy: boolean; onFollow: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2">
      <span className="min-w-0 break-words text-sm">
        <span className="block">{name}</span>
        {about && <span className="block text-xs text-gray-600 dark:text-gray-400">{about}</span>}
      </span>
      {following ? (
        <span className="inline-flex flex-none items-center gap-1.5 px-3.5 text-sm">
          Following
          <Check aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
        </span>
      ) : (
        <button onClick={onFollow} disabled={isBusy} aria-label={`Follow ${name}${about ? `, ${about}` : ''}`} className={`${add} bg-blue-600 hover:bg-blue-700`}>
          <Plus aria-hidden="true" className="h-3.5 w-3.5 flex-none" />
          Follow
        </button>
      )}
    </div>
  );
}
