/** Concerts of the user's artists that came after the trip was saved (#220), on its page: into the trip with one press. */
import { useState } from 'react';
import { swapText } from '@/lib/trips/costs';
import { otherConcerts, type Plan, type Swap, type TripRules } from '@/lib/trips/rules';
import type { TripData } from '@/lib/trips/load';
import { dayText, plural } from '@/lib/trips/view';
import VisaTag from '../VisaTag';

const SHOWN = 3;
const button = 'min-h-[44px] flex-none rounded-lg px-3 text-sm font-medium';

interface NewProps {
  plan: Plan;
  concerts: TripData['concerts'];
  rules: TripRules;
  /** The ids of those that are new. */
  fresh: number[];
  onAdd: (swap: Swap) => void;
  onTurnDown: (concert: Swap['concert']) => void;
}

export default function New({ plan, concerts, rules, fresh, onAdd, onTurnDown }: NewProps) {
  const [all, setAll] = useState(false);
  if (plan.out <= rules.today || plan.picks.length === 0) return null;
  const list = otherConcerts(concerts, plan, rules).filter((o) => fresh.includes(o.concert.id));
  if (list.length === 0) return null;
  return (
    <section aria-labelledby="new-title" className="mt-4 rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="new-title" className="text-lg font-semibold">New since you saved it</h2>
      <ul className="mt-2 grid gap-3">
        {(all ? list : list.slice(0, SHOWN)).map((swap) => {
          const { concert: c, gone, visa } = swap;
          const text = swapText(swap, plan, rules);
          return (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="min-w-0 flex-[1_1_14rem] break-words">
                <b className="font-semibold">{c.who}</b>, {c.city.name}, {dayText(c.day)}{visa && <> <VisaTag visa={visa} /></>}
                <p className="text-sm text-gray-700 dark:text-gray-300">{gone.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : `Fits into the trip, ${text}`}</p>
              </div>
              <button type="button" onClick={() => onTurnDown(c)} aria-label={`Not for this trip: ${c.who}, ${c.city.name}`} className={`${button} -ml-3 text-gray-700 hover:underline dark:text-gray-300`}>Not for this trip</button>
              <button type="button" onClick={() => onAdd(swap)} aria-label={`${gone.length > 0 ? 'Swap in' : 'Add'} the new ${c.who}, ${c.city.name}`} className={`${button} bg-blue-700 text-white hover:bg-blue-800`}>
                {gone.length > 0 ? 'Swap' : 'Add'}
              </button>
            </li>
          );
        })}
      </ul>
      {!all && list.length > SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 min-h-[44px] text-sm font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">{plural(list.length - SHOWN, 'more new concert', 'more new concerts')}</button>
      )}
    </section>
  );
}
