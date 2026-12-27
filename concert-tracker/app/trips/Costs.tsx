/** What the trip costs one person (#216), in euros, and what that is based on. */
import Link from 'next/link';
import { formatPrice } from '@/lib/concertRow';
import { moneyText } from '@/lib/currencies';
import { costsOf, housingBasis, ridesBasis, waysBasis } from '@/lib/trips/costs';
import type { Fare } from '@/lib/trips/fares';
import type { TripData } from '@/lib/trips/load';
import { waysOf, type Plan } from '@/lib/trips/rules';
import type { PaidStay } from '@/lib/trips/stays';
import type { Ticket } from '@/lib/trips/tickets';
import { about, listed, plural, unpricedText } from '@/lib/trips/view';

const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

/** `fare`: of a saved trip, the price of its flights. `tickets`: what is chosen for its ways. `stays`: what was paid for housing. */
export default function Costs({ plan, fare, tickets, stays, ...props }: { plan: Plan; fare?: Fare | null; tickets: Ticket[]; stays: PaidStay[] } & Pick<TripData, 'rules'>) {
  const rules = { ...props.rules, fare, tickets, stays };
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
        <p className="mt-3 text-sm">Not in the sum: {costs.unpriced.length === 1 ? 'the ticket' : 'the tickets'} for {listed(costs.unpriced.map(unpricedText))}. {costs.unpriced.some((c) => c.ticket) ? `We have no exchange rate for ${listed([...new Set(costs.unpriced.flatMap((c) => c.ticket?.currency ?? []))])}.` : 'No price is known yet.'}</p>
      )}
      {costs.loose.length > 0 && <p className="mt-3 text-sm">Not in the sum: {listed(costs.loose.map((p) => moneyText(p, rules.rates)))} for what this plan has no place for any more.</p>}
      {costs.unrated.length > 0 && (
        <p className="mt-3 text-sm">Estimated in the sum, though you entered {listed(costs.unrated.map((p) => formatPrice(p, true)))}: we have no exchange rate for {costs.unrated.length === 1 ? 'it' : 'them'} yet.</p>
      )}
      <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
        {waysBasis(plan, rules)} {ridesBasis(plan, rules)} {housingBasis(plan, rules)} <Link href="/settings#trips" className={link}>Change</Link>
      </p>
      {costs.converted && <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">Other currencies are converted at the central banks’ rates, by <a href="https://frankfurter.dev" target="_blank" rel="noopener noreferrer" className={link}>Frankfurter</a>.</p>}
    </section>
  );
}
