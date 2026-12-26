'use client';

/** The plan, day by day (#216): the ways, the concerts, and what else one could see on each day. */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Music, Pin, X } from 'lucide-react';
import { format } from 'date-fns';
import { concertDay, DAY_SECONDS as DAY } from '@/lib/concertDates';
import { shortPlace } from '@/lib/distance';
import type { Ends } from '@/lib/trips/cheaperDays';
import { swapText } from '@/lib/trips/costs';
import { place } from '@/lib/trips/links';
import type { TripData } from '@/lib/trips/load';
import { isWeekend, otherConcerts, ridesOf, wayProblems, waysOf, type Plan, type Swap, type TripConcert, type TripDays, type TripRules, type Way } from '@/lib/trips/rules';
import { chosenFor, ticketName, wayKey, waysThere, type InTimeFor, type Ticket } from '@/lib/trips/tickets';
import { PART, type Ask, type Part } from '@/lib/trips/timetable';
import { dayText } from '@/lib/trips/view';
import type { NamedWay } from './ByHand';
import type { ByAir } from './Choose';
import { button, quiet } from './styles';
import { listed, RideRow, TimesFrom, WayRow } from './Rides';
import { useRideTimes } from './useRideTimes';
import VisaTag from './VisaTag';

/** Of the other concerts of a day, so many are shown at first. */
const SHOWN = 2;
const iconButton = 'grid h-11 w-11 flex-none place-items-center rounded-lg border';

const partOf = (day: number): Part => (isWeekend(day) ? 'day' : 'evening');

interface DaysProps extends Pick<TripData, 'concerts' | 'rules' | 'home'> {
  plan: Plan;
  must: TripConcert[];
  /** What is chosen for its ways (#358). */
  tickets: Ticket[];
  onTickets: (next: Ticket[], text: string) => void;
  /** Other days the trip could have for the way there, and back. */
  near: Ends<TripDays[]>;
  onDays: (days: TripDays) => void;
  onDrop: (c: TripConcert) => void;
  onAdd: (swap: Swap) => void;
  onPin: (c: TripConcert) => void;
}

export default function Days({ plan, must, concerts, rules, home, tickets, onTickets, near, onDays, onDrop, onAdd, onPin }: DaysProps) {
  const others = useMemo(() => {
    const byDay = new Map<number, Swap[]>();
    for (const o of otherConcerts(concerts, plan, rules)) byDay.set(o.concert.day, [...(byDay.get(o.concert.day) ?? []), o]);
    return byDay;
  }, [concerts, plan, rules]);
  const rides = ridesOf(plan.picks, rules);
  const [first, last] = [plan.picks[0], plan.picks[plan.picks.length - 1]];
  const ways = waysOf(plan);
  const problems = wayProblems(plan);
  const from = shortPlace(home);
  /** The ways there and back by land are asked about like a ride. */
  const there: Ask | null = ways?.there.by === 'land' ? { from: 'home', to: first.city.key, day: plan.out, part: partOf(plan.out) } : null;
  const back: Ask | null = ways?.back.by === 'land' ? { from: last.city.key, to: 'home', day: plan.back, part: partOf(plan.back) } : null;
  const askOf = (r: (typeof rides)[number]): Ask => ({ from: r.from.key, to: r.to.key, day: r.day, part: PART[r.when] });
  const asks = [there, ...rides.filter((r) => r.hours !== Infinity).map(askOf), back].flatMap((a) => a ?? []);
  const timesOf = useRideTimes(asks);

  const { of, loose } = chosenFor(plan, rules, tickets);
  const ends = waysThere(plan);
  const wayThere: NamedWay | null = ends && { ...ends.there, from, to: first.city.name };
  const wayBack: NamedWay | null = ends && { ...ends.back, from: last.city.name, to: from };
  /** What a row needs to show the chosen one, and to choose another. */
  const choosing = (way: NamedWay, places: { from: string; to: string }, part: Part, concert: InTimeFor | null, air: ByAir | null = null, other: NamedWay | null = null) => {
    const chosen = of(way);
    return {
      chosen, inTimeFor: concert,
      choice: way.day < rules.today ? null : { way, places, part, concert, air, other, otherOver: other !== null && other.day < rules.today, chosen, otherTicket: (other && of(other)?.ticket) ?? null, tickets, onTickets },
    };
  };
  const airOf = (mine: Way, other: NamedWay, others: Way, cityId: number): ByAir | null =>
    mine.by === 'air' && mine.from && mine.to
      ? { home: mine.from, city: mine.to, cityId, near, onDays, other: others.by === 'air' && others.from && others.to && other.day >= rules.today ? { way: other, home: others.from, city: others.to, concert: other.start === 'home' ? first : null } : null } : null;

  return (
    <>
      {plan.picks.length === 0 && <p className="mt-4 rounded-xl bg-white p-4 dark:bg-gray-800">No concert is left in this trip. Add one below, or undo.</p>}
      {loose.length > 0 && (
        <ul aria-label="Chosen, but not in this plan" className="mt-3 grid gap-2">
          {loose.map((t, i) => (
            <li key={i} className="flex items-center gap-3 rounded-xl border border-amber-600 bg-amber-50 p-3 text-sm dark:border-amber-500 dark:bg-amber-950/40">
              <p className="min-w-0 flex-1 break-words">
                {ticketName(t)}, {t.legs.map((l) => [dayText(l.day), [l.from, l.to].filter(Boolean).join(' → ')].filter(Boolean).join(' ')).join(' and ')}: you chose {t.legs.length > 1 ? 'these' : 'this'}, but the trip has no such way any more.
              </p>
              <button type="button" onClick={() => onTickets(tickets.filter((o) => o !== t), `${ticketName(t)} removed`)} aria-label={`Remove ${ticketName(t)}`} className={`${button} flex-none`}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <ol aria-label="Day by day" className="mt-3 grid gap-2">
        {Array.from({ length: (plan.back - plan.out) / DAY + 1 }, (_, i) => plan.out + i * DAY).map((day) => {
          const today = plan.picks.find((c) => c.day <= day && day <= c.last);
          const rideOn = (first: boolean) => rides.filter((r) => r.day === day && r.first === first).map((r) => {
            const way = { start: r.from.key, end: r.to.key, day: r.day, from: r.from.name, to: r.to.name };
            return <RideRow key={wayKey(way)} ride={r} known={timesOf(askOf(r))} rules={rules} onDrop={onDrop} {...choosing(way, { from: place(r.from), to: place(r.to) }, PART[r.when], r.before)} />;
          });
          const [before, after] = [rideOn(true), rideOn(false)];
          const more = others.get(day);
          const free = !today && after.length === 0 && day !== plan.out && day !== plan.back;
          return (
            <li key={day} className={`grid grid-cols-[2.75rem_minmax(0,1fr)] gap-3 rounded-xl p-3 ${isWeekend(day) ? 'bg-gray-200/70 dark:bg-gray-800' : 'bg-white dark:bg-gray-800/50'}`}>
              <div className="text-center leading-tight">
                <b className="block font-head text-2xl tabular-nums">{format(concertDay(day), 'd')}</b>
                <span className="text-xs text-gray-700 dark:text-gray-300">{format(concertDay(day), 'EEE')}</span>
              </div>
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-center gap-3">
                {day === plan.out && ways && <WayRow key={wayKey(wayThere!)} {...choosing(wayThere!, { from: home.name, to: place(first.city) }, partOf(day), first, airOf(ways.there, wayBack!, ways.back, first.city.key), wayBack)} from={from} to={first.city.name} way={ways.there} ask={there} known={there ? timesOf(there) : undefined} concert={first.day === day} problem={problems.there} when={!isWeekend(day) ? 'after work' : first.day === day ? 'in the morning' : 'during the day'} />}
                {before}
                {today && <Concert concert={today} day={day} must={must.includes(today)} onDrop={() => onDrop(today)} onPin={() => onPin(today)} />}
                {free && <p className={quiet}>{isWeekend(day) ? 'Free day' : 'Work day, free evening'}</p>}
                {more && <Others key={plan.out} list={more} plan={plan} rules={rules} onAdd={onAdd} />}
                {after}
                {day === plan.back && ways && <WayRow key={wayKey(wayBack!)} {...choosing(wayBack!, { from: place(last.city), to: home.name }, partOf(day), null, airOf(ways.back, wayThere!, ways.there, last.city.key), wayThere)} from={last.city.name} to={from} way={ways.back} ask={back} known={back ? timesOf(back) : undefined} problem={problems.back} when={isWeekend(day) ? 'during the day' : 'after work'} />}
              </div>
            </li>
          );
        })}
      </ol>
      {asks.some((a) => listed(timesOf(a)).length > 0) && <TimesFrom />}
    </>
  );
}

function Concert({ concert: c, day, must, onDrop, onPin }: { concert: TripConcert; day: number; must: boolean; onDrop: () => void; onPin: () => void }) {
  const days = (c.last - c.day) / DAY + 1;
  return (
    <div className="flex items-start gap-2.5">
      <Music aria-hidden="true" className="mt-0.5 h-5 w-5 flex-none text-red-700 dark:text-red-400" />
      <div className="min-w-0 flex-1 break-words">
        <Link href={`/concerts/${c.id}`} prefetch={false} className="font-semibold underline decoration-gray-400 decoration-1 underline-offset-4 hover:decoration-current">{c.who}</Link>
        {' '}
        {c.acts.some((a) => a.favorite) && <span className="ml-1 whitespace-nowrap rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-800 dark:bg-red-900/60 dark:text-red-200">Favorite</span>}
        <p className={quiet}>{c.city.name} · {c.venue}{days > 1 && ` · day ${(day - c.day) / DAY + 1} of ${days}`}</p>
        {c.what && day === c.day && <p className={quiet}>{c.what}</p>}
        {c.delisted && <p className="text-sm text-red-700 dark:text-red-400">No longer listed at the source, it may be cancelled</p>}
      </div>
      {day === c.day && (
        <>
          <button
            type="button" onClick={onPin} aria-pressed={must} aria-label={`Must see ${c.who}, ${c.city.name}`} title="Must see"
            className={`${iconButton} ${must ? 'border-red-700 bg-red-700 text-white' : 'border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:hover:bg-gray-700'}`}
          >
            <Pin aria-hidden="true" className="h-4 w-4" />
          </button>
          <button type="button" onClick={onDrop} aria-label={`Take out ${c.who}, ${c.city.name}`} title="Take out" className={`${iconButton} border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:hover:bg-gray-700`}>
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </>
      )}
    </div>
  );
}

/** The other concerts of a day, each with what it would change. */
function Others({ list, plan, rules, onAdd }: { list: Swap[]; plan: Plan; rules: TripRules; onAdd: (swap: Swap) => void }) {
  const [all, setAll] = useState(false);
  const seen = new Set(plan.picks.flatMap((c) => c.acts.map((a) => a.id)));
  return (
    <div className="grid gap-1.5">
      <ul className="grid gap-1.5" aria-label="Other concerts of yours">
        {(all ? list : list.slice(0, SHOWN)).map((swap) => {
          const { concert: c, gone, visa } = swap;
          const again = c.acts.length > 0 && c.acts.every((a) => seen.has(a.id));
          return (
            <li key={c.id} className="flex items-center gap-3 rounded-lg border border-dashed border-gray-400 px-3 py-1.5 text-sm dark:border-gray-500">
              <div className="min-w-0 flex-1 break-words">
                <span className="font-medium">{c.who}</span>
                {visa && <> <VisaTag visa={visa} /></>}
                <p className="text-gray-700 dark:text-gray-300">
                  {c.city.name}
                  {again && gone.length === 0 && ' · again'}
                  {plan.picks.length > 0 && ` · ${swapText(swap, plan, rules)}`}
                </p>
              </div>
              <button type="button" onClick={() => onAdd(swap)} aria-label={`${gone.length > 0 ? 'Swap in' : 'Add'} ${c.who}, ${c.city.name}`} className="min-h-[44px] flex-none rounded-lg border border-gray-300 bg-white px-3 font-medium hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:hover:bg-gray-700">
                {gone.length > 0 ? 'Swap' : 'Add'}
              </button>
            </li>
          );
        })}
      </ul>
      {!all && list.length > SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="min-h-[44px] justify-self-start text-sm font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">{list.length - SHOWN} more on this day</button>
      )}
    </div>
  );
}
