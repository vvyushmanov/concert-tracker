'use client';

/**
 * A saved trip while the user has no home city: there is no plan without one, but the trip is theirs all the same.
 * They took the city out of the settings, or joined a friend's trip before they set one (#221).
 */
import Link from 'next/link';
import type { Sharing } from '@/lib/trips/friends';
import type { SavedTrip } from '@/lib/trips/saved';
import { daysText } from '@/lib/trips/view';
import ConcertList from '../ConcertList';
import { useList } from '../WhatHappened';
import ForFriends, { Company } from './ForFriends';
import { useSaved } from './useSaved';

export default function WithoutHome({ saved, sharing, over }: { saved: SavedTrip; sharing: Sharing; over: boolean }) {
  const { say, refresh } = useList();
  const { describe, remove } = useSaved(saved, refresh);
  const days = saved.plan.days!; // a saved trip has days
  return (
    <>
      <h1 className="break-words text-4xl font-bold">{saved.name}</h1>
      <p className="mt-1 text-gray-600 dark:text-gray-400">{daysText(days, true)}</p>
      <Company company={sharing.company} />
      <p className="mt-4"><Link href="/settings" className="text-blue-700 underline underline-offset-2 dark:text-blue-400">Set your home city</Link> to plan this trip: the way there and what it costs depend on it.</p>
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <ConcertList days={days} concerts={sharing.concerts} />
        <div className="grid min-w-0 content-start gap-4">
          {!over && <ForFriends sharing={sharing} onChange={(shown) => describe({ shown })} />}
          <button type="button" onClick={async () => (await remove()) || say({ text: 'The trip is not deleted. Try again in a moment.' })} className="min-h-[44px] justify-self-start rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-red-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-red-400 dark:hover:bg-gray-700">
            Delete trip
          </button>
        </div>
      </div>
    </>
  );
}
