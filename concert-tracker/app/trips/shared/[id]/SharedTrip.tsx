'use client';

/** A trip that a friend shows (#221): its days, cities and concerts, and the button to join. */
import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { FriendTrip } from '@/lib/trips/friends';
import { dayCount } from '@/lib/trips/rules';
import { daysText, listed, plural } from '@/lib/trips/view';
import ConcertList from '../../ConcertList';
import { send } from '../../send';
import { carryOver, useRefresh } from '../../useRefresh';

const RouteMap = dynamic(() => import('../../RouteMap'), { ssr: false, loading: () => <div className="h-64 rounded-xl bg-gray-200 dark:bg-gray-800 lg:h-72" /> });

/** `hides`: the one who looks shows friends nothing. */
export default function SharedTrip({ trip, hides }: { trip: FriendTrip; hides: boolean }) {
  const { friend, concerts } = trip;
  const places = concerts.flatMap(({ city: { lat, lon, ...city } }) => (lat === null || lon === null ? [] : { ...city, lat, lon }));
  return (
    <>
      <h1 className="break-words text-4xl font-bold">{trip.title}</h1>
      <p className="mt-1 break-words text-gray-600 dark:text-gray-400">{friend} · {daysText(trip, true)} · {plural(dayCount(trip), 'day')}</p>
      {trip.others.length > 0 && <p className="mt-1 break-words">Also in: <b className="font-semibold">{listed(trip.others)}</b></p>}
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <ConcertList days={trip} concerts={concerts} />
        <div className="grid min-w-0 content-start gap-4">
          <Join trip={trip} hides={hides} />
          {places.length > 0 && <RouteMap cities={places} home={null} />}
        </div>
      </div>
    </>
  );
}

function Join({ trip: { id, friend, mine }, hides }: { trip: FriendTrip; hides: boolean }) {
  const router = useRouter();
  const { refresh } = useRefresh();
  const [state, setState] = useState<'joining' | 'failed' | null>(null);
  const join = async () => {
    setState('joining');
    const answer = await send(`/${id}/join`, 'POST');
    if (!answer?.ok) {
      setState('failed');
      if (answer?.status === 404) refresh(); // it isn't shown any more, and the page says so
      return;
    }
    const { marked } = answer.body;
    carryOver({ text: `You are in, and this trip is yours${marked > 0 ? `. ${plural(marked, 'concert')} marked Interested` : ''}` });
    router.push(`/trips/${answer.body.id}`);
  };
  return (
    <section aria-labelledby="join-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="join-title" className="text-lg font-semibold">{mine === null ? 'Come along' : 'You are in'}</h2>
      {mine !== null ? (
        <p className="mt-1"><Link href={`/trips/${mine}`} className="inline-flex min-h-[44px] items-center text-blue-700 underline underline-offset-2 dark:text-blue-400">Your own trip</Link></p>
      ) : (
        <>
          <p className="mt-1 break-words text-sm">
            You get a trip of your own with these days and concerts. Change it as you like: {friend}’s stays as it is.{' '}
            {hides ? `You hide your concerts from friends, so ${friend} isn’t told.` : `${friend} gets a message.`}
          </p>
          <button type="button" onClick={join} disabled={state === 'joining'} className="mt-3 min-h-[44px] rounded-lg bg-blue-700 px-5 font-medium text-white hover:bg-blue-800 disabled:opacity-60">Join this trip</button>
          {state === 'failed' && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">That didn’t work. Try again in a moment.</p>}
        </>
      )}
    </section>
  );
}
