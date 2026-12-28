'use client';

/**
 * When flying a few days earlier or later is cheaper (#392): what one saves, what else changes, and one press to take these days.
 * And when there is no flight on a day of the trip (#404).
 */
import Waiting from '@/app/components/Waiting';
import { utcDayStart } from '@/lib/concertDates';
import { euros } from '@/lib/flights/view';
import { AROUND, canCompare, cheaperDays, daysChanged, daysWithFlight, openFlights, otherDaysFor, whatChanges, type CheaperDays, type OpenFlight } from '@/lib/trips/cheaperDays';
import type { Plan, TripDays, TripRules } from '@/lib/trips/rules';
import type { PaidStay } from '@/lib/trips/stays';
import type { Ticket } from '@/lib/trips/tickets';
import { dayText, plural } from '@/lib/trips/view';
import { useAirports } from './Airports';
import NoFlight from './NoFlight';
import { button, quiet } from './styles';
import { useDayPrices } from './useDayPrices';

interface OtherDaysProps {
  plan: Plan;
  rules: TripRules;
  tickets: Ticket[];
  stays: PaidStay[];
  onTake: (days: TripDays) => void;
}

/** As high in each state: what is below stays where it is when the answer comes. */
const line = `mt-3 flex min-h-[44px] items-center ${quiet}`;

export default function OtherDays({ plan, onTake, ...props }: OtherDaysProps) {
  const rules = { ...props.rules, tickets: props.tickets, stays: props.stays };
  const { there, back } = openFlights(plan, rules);
  const flights = [there, back].filter((f) => f !== null);
  const { of, retry } = useDayPrices(flights);
  const airports = useAirports();
  const found = flights.map(of);
  if (found.every((m) => m === null)) return null;
  if (found.some((m) => m === undefined)) return <div className={line}><Waiting>Looking for cheaper flights up to {AROUND} days earlier or later…</Waiting></div>;

  if (found.includes('failed')) {
    return <p className={line}>Flight prices of other days could not be loaded.<button type="button" onClick={retry} className="ml-1 min-h-[44px] px-2 font-medium underline underline-offset-2">Try again</button></p>;
  }

  const monthOf = (f: OpenFlight | null) => { const m = f && of(f); return m && m !== 'failed' ? m : null; };
  const prices = { there: monthOf(there)?.prices ?? null, back: monthOf(back)?.prices ?? null };
  const none = (['there', 'back'] as const).flatMap((end) => {
    const [flight, list] = [{ there, back }[end], prices[end]];
    const near = flight && list && daysWithFlight([{ flight, prices: list }], end, otherDaysFor(plan, end, rules) ?? []);
    return near ? [{ end, flights: [flight], near }] : [];
  });
  const lookAtAll = () => {
    for (const { end } of none) airports.pickAll(plan.picks[end === 'there' ? 0 : plan.picks.length - 1].city.key);
    airports.open(none[0].end);
  };
  const missing = none.length > 0 && (
    <section aria-label="Days without a flight" className="mt-3 grid gap-3 rounded-xl border border-amber-600 bg-amber-50 p-3 text-sm dark:border-amber-500 dark:bg-amber-950/40">
      {none.map((n) => <NoFlight key={n.end} {...n} onTake={onTake} />)}
      <div className="grid justify-items-start gap-2">
        <p>Another airport may have one on that day.</p>
        <button type="button" onClick={lookAtAll} className={button}>Look at all airports</button>
      </div>
    </section>
  );
  if (!canCompare({ there, back }, prices)) return missing || null;
  const list = cheaperDays(plan, prices, rules);
  const seen = dayText(utcDayStart(Math.min(...flights.flatMap((f) => monthOf(f)?.seenAt ?? []))));
  if (list.length === 0) return missing || <p className={line}>Flying up to {AROUND} days earlier or later saves nothing worth it, by the prices of {seen}.</p>;
  const row = (c: CheaperDays) => {
    const name = daysChanged(c.days, plan);
    return (
      <div className="flex items-center gap-3 py-3">
        <div className="min-w-0 flex-1 break-words">
          <p><b className="font-semibold">{name}</b>: about {euros(Math.round(c.saved))} less</p>
          <p>{whatChanges(c)}</p>
        </div>
        <button type="button" onClick={() => onTake(c.days)} aria-label={`Take: ${name}`} className={`${button} flex-none`}>Take</button>
      </div>
    );
  };
  const [best, ...more] = list;
  const cheaper = (
    <section aria-label="Cheaper on other days" className="mt-3 rounded-xl border border-green-700 bg-green-50 px-3 text-sm dark:border-green-600 dark:bg-green-950/40">
      {row(best)}
      {more.length > 0 && (
        <details>
          <summary className="min-h-[44px] cursor-pointer py-3 font-medium">{plural(more.length, 'other way')} to save</summary>
          <ul aria-label="Other days that save" className="divide-y divide-green-700/30 dark:divide-green-600/40">{more.map((c) => <li key={daysChanged(c.days, plan)}>{row(c)}</li>)}</ul>
        </details>
      )}
      <p className="pb-3">All concerts still fit. By the lowest prices of single tickets on {seen}, for one person: a ticket there and back may cost another sum.</p>
    </section>
  );
  return <>{missing}{cheaper}</>;
}
