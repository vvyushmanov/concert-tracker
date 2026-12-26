/** Concerts just before and after the trip's days (#406): each with the days the trip would have, into it with one press. */
import { useState } from 'react';
import { daysChanged } from '@/lib/trips/cheaperDays';
import { euros } from '@/lib/flights/view';
import type { NearConcert } from '@/lib/trips/nearDays';
import { byDay, type Plan } from '@/lib/trips/rules';
import { dayText, plural } from '@/lib/trips/view';
import { button } from './styles';
import VisaTag from './VisaTag';

const SHOWN = 3;

/** `list`: the best first. */
export default function NearConcerts({ list, plan, onAdd }: { list: NearConcert[]; plan: Plan; onAdd: (near: NearConcert) => void }) {
  const [all, setAll] = useState(false);
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, SHOWN);
  const more = list.length - shown.length;
  return (
    <section aria-labelledby="near-title" className="mt-4 rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="near-title" className="font-semibold">Just before and after these days</h2>
      <ul className="mt-2 grid gap-3">
        {byDay(shown.map((n) => n.concert)).map((c) => {
          const near = shown.find((n) => n.concert === c)!;
          const { extra, visa } = near;
          return (
            <li key={c.id} className="flex items-center gap-3 text-sm">
              <div className="min-w-0 flex-1 break-words">
                <b className="font-semibold">{c.who}</b>, {c.city.name}, {dayText(c.day)}{visa && <> <VisaTag visa={visa} /></>}
                <p className="text-gray-700 dark:text-gray-300">
                  {daysChanged(near.plan, plan)}{extra !== 0 && ` · about ${euros(Math.abs(extra))} ${extra > 0 ? 'more' : 'less'}`}
                </p>
              </div>
              <button type="button" onClick={() => onAdd(near)} aria-label={`Add ${c.who}, ${c.city.name}: ${daysChanged(near.plan, plan)}`} className={`${button} flex-none`}>Add</button>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <button type="button" onClick={() => setAll(true)} className="mt-1 min-h-[44px] text-sm font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">{plural(more, 'more concert')}</button>
      )}
    </section>
  );
}
