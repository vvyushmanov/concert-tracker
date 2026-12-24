import type { ReactNode } from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { auth } from '@/auth';
import { serverToday } from '@/lib/concertDates';
import { flightKeys } from '@/lib/flights/job';
import { getHome } from '@/lib/homeCity';
import { openPlan } from '@/lib/trips/address';
import { readFare } from '@/lib/trips/fareRows';
import { loadTrip } from '@/lib/trips/load';
import { getSharing } from '@/lib/trips/friends';
import { getTrip } from '@/lib/trips/saved';
import { daysText } from '@/lib/trips/view';
import SavedTrip from './SavedTrip';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your trip' };

/** A saved trip (#217). Somebody else's is not found: what a friend shows of theirs is on a page of its own, shared/[id]. */
export default async function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  if (!session) redirect(`/login?callbackUrl=${encodeURIComponent(`/trips/${id}`)}`);
  const userId = parseInt(session.user.id);
  const [saved, sharing] = /^\d{1,9}$/.test(id) ? await Promise.all([getTrip(userId, Number(id)), getSharing(userId, Number(id))]) : [null, null];
  if (!saved || !sharing) notFound();

  const trip = await loadTrip(userId, saved.plan, undefined, saved.createdAt);
  const problem = 'problem' in trip;
  const { plan } = problem ? { plan: null } : openPlan(saved.plan, trip.concerts, trip.rules, () => [], true);
  const [{ departures }, keys] = await Promise.all([getHome(userId), flightKeys()]);
  const fare = plan && await readFare(saved.id, plan, departures, serverToday());
  const back: ReactNode = (
    <Link href="/trips" className="-ml-1 inline-flex min-h-[44px] items-center gap-1.5 px-1 text-sm font-medium text-blue-700 hover:underline dark:text-blue-400">
      <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
      My trips
    </Link>
  );
  return (
    <div className="min-h-page bg-gray-50 pb-24 pt-4 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:pt-6">
      <div className="page-column">
        {back}
        {problem ? (
          // With days there is always a plan, unless the home city was taken out of the settings
          <>
            <h1 className="break-words text-4xl font-bold">{saved.name}</h1>
            <p className="mt-1 text-gray-600 dark:text-gray-400">{daysText(saved.plan.days, true)}</p>
            <p className="mt-4"><Link href="/settings" className="text-blue-700 underline underline-offset-2 dark:text-blue-400">Set your home city</Link> to see this trip: the way there and what it costs depend on it.</p>
          </>
        ) : (
          <SavedTrip key={saved.id} trip={trip} saved={saved} fare={fare} sources={{ free: keys.aviasales !== null, live: keys.ignav !== null }} sharing={sharing} />
        )}
      </div>
    </div>
  );
}
