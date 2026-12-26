import type { ReactNode } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { planHref, readAddress } from '@/lib/trips/address';
import { currentIds, loadTrip, type Problem } from '@/lib/trips/load';
import PlanClient from './PlanClient';

export const dynamic = 'force-dynamic';
// The page has a <title> of its own: Next.js draws the one from here anew with every answer of the server, and a change
// of the plan that loads more days would leave the page without a title for a moment (#333).
export const metadata = { title: null };
const title = <title>Plan a trip</title>;

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';
const WHY: Record<Problem, ReactNode> = {
  home: <><Link href="/settings" className={link}>Set your home city</Link> first: how long a trip takes and what it costs depends on it.</>,
  gone: 'There is no concert to plan it around. Open one and press “Plan a trip”.',
  over: 'This concert is over, or it is today.',
  here: 'This concert is in your home city, or an evening away from it.',
  nowhere: 'We don’t know yet where the city of this concert is. New cities get their place on the map within a day.',
};

/** A trip around a concert, or several (#216). Everything about it is in the address (lib/trips/address.ts). */
export default async function PlanPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const address = readAddress({ get: (key) => [query[key]].flat()[0] ?? null });
  const session = await auth();
  if (!session) redirect(`/login?callbackUrl=${encodeURIComponent(planHref(address))}`);

  // Concerts that were merged since: the address names the ones that are left
  const [must, picks] = await Promise.all([currentIds(address.must), currentIds(address.picks)]);
  if (must.join() !== address.must.join() || picks.join() !== address.picks.join()) redirect(planHref({ ...address, must, picks }));

  const trip = await loadTrip(parseInt(session.user.id), address);
  if (!('problem' in trip)) return <>{title}<PlanClient trip={trip} userId={session.user.id} /></>;
  return (
    <div className="min-h-page bg-gray-50 py-6 dark:bg-gray-900 sm:py-8">
      {title}
      <div className="page-column">
        <h1 className="text-4xl font-bold">Plan a trip</h1>
        <p className="mt-4">{WHY[trip.problem]}</p>
        <p className="mt-4"><Link href="/" className={link}>All concerts</Link></p>
      </div>
    </div>
  );
}
