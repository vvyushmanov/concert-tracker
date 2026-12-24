/** A saved trip and the user's friends (#221): who is in, and whether friends see it. */
import { useMemo } from 'react';
import Link from 'next/link';
import type { Sharing } from '@/lib/trips/friends';
import { listed } from '@/lib/trips/view';
import { useSwitches } from './useSwitches';

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

/** The friends who are in; one who shows their own trip has a link to it. */
export function Company({ company }: Pick<Sharing, 'company'>) {
  if (company.length === 0) return null;
  return (
    <p className="mt-1 break-words">
      With {company.map(({ name, trip }, i) => (
        <span key={name}>
          {i > 0 && (i === company.length - 1 ? ' and ' : ', ')}
          {trip === null ? <b className="font-semibold">{name}</b> : <Link href={`/trips/shared/${trip}`} className={`font-semibold ${link}`}>{name}</Link>}
        </span>
      ))}
    </p>
  );
}

/** `kept`: concerts of the plan that friends don't see, `all`: how many it has. `onChange`: false when it isn't saved. */
export default function ForFriends({ sharing, kept, all, onChange }: { sharing: Sharing; kept: string[]; all: number; onChange: (shown: boolean) => Promise<boolean> }) {
  const loaded = useMemo(() => ({ shown: sharing.shown }), [sharing.shown]);
  const { now: { shown }, change, failed } = useSwitches(loaded, (changed) => onChange(changed.shown!));
  return (
    <section aria-labelledby="friends-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="friends-title" className="text-lg font-semibold">Friends</h2>
      <label className="mt-1 flex min-h-[44px] cursor-pointer items-center gap-3 py-1.5">
        <input type="checkbox" checked={shown} onChange={(e) => change('shown', e.target.checked)} className="h-5 w-5 flex-none accent-blue-700" />
        <span>Show this trip to my friends</span>
      </label>
      {failed && <p role="alert" className="mt-1 text-red-700 dark:text-red-400">That is not saved. Try again in a moment.</p>}
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
        They see its days, cities and concerts, and can join. Never its name, your notes, the costs or anything about visas.
        {sharing.company.length > 0 && ' Whoever joined keeps a trip of their own.'}
      </p>
      {shown && (
        sharing.hidesAll ? <p className="mt-2 text-sm">You hide all your concerts from friends, so they don’t see this trip either. <Link href="/settings?tab=privacy" className={link}>Privacy settings</Link></p>
        : sharing.friends === 0 ? <p className="mt-2 text-sm">You have no friends here yet. <Link href="/friends" className={link}>Add one</Link></p>
        : kept.length === all ? <p className="mt-2 text-sm">{all === 0 ? 'It has no concerts' : 'You keep all its concerts private'}, so friends don’t see the trip.</p>
        : kept.length > 0 && <p className="mt-2 break-words text-sm">You keep {listed(kept)} private: friends don’t see {kept.length === 1 ? 'it' : 'them'} here.</p>
      )}
    </section>
  );
}
