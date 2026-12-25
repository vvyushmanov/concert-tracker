/** What the trip costs one person (#216), what that is based on, and where to look it up. */
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { euros } from '@/lib/flights/view';
import { costsOf, waysBasis } from '@/lib/trips/costs';
import type { Fare } from '@/lib/trips/fares';
import { searchLinks } from '@/lib/trips/links';
import type { TripData } from '@/lib/trips/load';
import { waysOf, type Plan } from '@/lib/trips/rules';
import { about, listed, plural, unpricedText } from '@/lib/trips/view';

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

/** `fare`: of a saved trip, the price of its flights. */
export default function Costs({ plan, home, fare, ...props }: { plan: Plan; fare?: Fare | null } & Pick<TripData, 'rules' | 'home'>) {
  const rules = { ...props.rules, fare };
  const ways = waysOf(plan);
  if (!ways) return null;
  const costs = costsOf(plan, rules);
  const rows = [
    { name: ways.there.by === 'air' || ways.back.by === 'air' ? 'Flights' : 'There and back', euros: costs.ways, color: 'bg-red-600' },
    { name: 'Trains and buses', euros: costs.rides, color: 'bg-amber-500' },
    { name: `Housing, ${plural(costs.nights, 'night')}`, euros: costs.housing, color: 'bg-gray-700 dark:bg-gray-300' },
    { name: 'Concert tickets', euros: costs.tickets, color: 'bg-gray-400 dark:bg-gray-500' },
  ].filter((r) => r.euros > 0);
  return (
    <section aria-labelledby="costs-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="costs-title" className="text-lg font-semibold">What it costs</h2>
      <div aria-hidden="true" className="mt-3 flex h-3 gap-0.5 overflow-hidden rounded-full">
        {rows.map((r) => <span key={r.name} className={r.color} style={{ flexGrow: r.euros }} />)}
      </div>
      <dl className="mt-3 grid gap-1.5 tabular-nums">
        {rows.map((r) => (
          <div key={r.name} className="flex justify-between gap-3">
            <dt className="flex items-center gap-2"><span aria-hidden="true" className={`h-2.5 w-2.5 rounded-sm ${r.color}`} />{r.name}</dt>
            <dd>{about(r.euros)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-3 border-t border-gray-200 pt-1.5 font-semibold dark:border-gray-700">
          <dt>For one person</dt>
          <dd>{about(costs.total)}</dd>
        </div>
      </dl>
      {costs.unpriced.length > 0 && (
        <p className="mt-3 text-sm">Not in the sum: {costs.unpriced.length === 1 ? 'the ticket' : 'the tickets'} for {listed(costs.unpriced.map(unpricedText))}. {costs.unpriced.some((c) => c.ticket) ? 'Only prices in euros are added up.' : 'No price is known yet.'}</p>
      )}
      <h3 className="mt-4 text-sm font-semibold">Look it up</h3>
      <ul className="mt-1 grid">
        {searchLinks(plan, home.name, rules).map((l, i) => (
          <li key={`${i} ${l.text}`}>
            <a href={l.href} target="_blank" rel="noopener noreferrer" className={`inline-flex min-h-[44px] items-center gap-1.5 text-sm ${link}`}>{l.text}<ExternalLink aria-hidden="true" className="h-3.5 w-3.5 flex-none" /></a>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
        {waysBasis(plan, rules)} Rides between cities are worked out from the distance. Housing is your usual {euros(rules.nightEuros)} a night. <Link href="/settings#trips" className={link}>Change</Link>
      </p>
    </section>
  );
}
