import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { auth } from '@/auth';
import { hiding } from '@/lib/friends';
import { friendTrips } from '@/lib/trips/friends';
import SharedTrip from './SharedTrip';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'A friend’s trip' };

/** A trip that a friend shows (#221). Any other is not found, also the user's own. */
export default async function SharedTripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  if (!session) redirect(`/login?callbackUrl=${encodeURIComponent(`/trips/shared/${id}`)}`);
  const userId = parseInt(session.user.id);
  const [[trip], hidden] = /^\d{1,9}$/.test(id) ? await Promise.all([friendTrips(userId, { id: Number(id) }), hiding([userId])]) : [[], new Set()];
  if (!trip) notFound();
  return (
    <div className="min-h-page bg-gray-50 pb-24 pt-4 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:pt-6">
      <div className="page-column">
        <Link href="/trips" className="-ml-1 inline-flex min-h-[44px] items-center gap-1.5 px-1 text-sm font-medium text-blue-700 hover:underline dark:text-blue-400">
          <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
          Trips
        </Link>
        <SharedTrip trip={trip} hides={hidden.has(userId)} />
      </div>
    </div>
  );
}
