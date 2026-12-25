/** The ways of a plan, there, back and in between: by the timetable where there is one (#222), else as estimated. */
import type { ReactNode } from 'react';
import { Plane, TrainFront } from 'lucide-react';
import type { Ride, TripConcert, TripRules, Way } from '@/lib/trips/rules';
import { bestOf, bestRide, connectionText, lateText, linesText, rideProblem, type Ask, type Connection, type Times } from '@/lib/trips/timetable';
import { about, plural, rideText, wayText } from '@/lib/trips/view';

const quiet = 'text-sm text-gray-600 dark:text-gray-400';
const problemText = 'text-sm text-red-700 dark:text-red-400';
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';
const train = <TrainFront aria-hidden="true" className="h-5 w-5" />;

/** undefined: being asked for; null: nobody knows. */
type Known = Times | null | undefined;
export const listed = (times: Known): Connection[] => (Array.isArray(times) ? times : []);

function Move({ icon, from, to, children }: { icon: ReactNode; from: string; to: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-0.5 text-gray-600 dark:text-gray-400">{icon}</span>
      <div className="min-w-0 break-words">
        <b className="font-semibold">{from} → {to}</b>
        {children}
      </div>
    </div>
  );
}

function Timed({ best, times, when, euros }: { best: Connection; times: Connection[]; when: string; euros: number }) {
  const others = times.filter((c) => c !== best);
  return (
    <>
      <p className="text-sm tabular-nums">{connectionText(best)} <span className="text-gray-600 dark:text-gray-400">· {about(euros)}</span></p>
      <p className={quiet}>{linesText(best)}</p>
      {others.length > 0 && (
        <details>
          <summary className={`inline-flex min-h-[44px] cursor-pointer items-center text-sm ${link}`}>{plural(others.length, 'other')} {when}</summary>
          <ul className="grid gap-2 pb-1">
            {others.map((c, i) => <li key={i} className="text-sm tabular-nums">{connectionText(c)}<span className={`block ${quiet}`}>{linesText(c)}</span></li>)}
          </ul>
        </details>
      )}
    </>
  );
}

const Guess = ({ times }: { times: Known }) =>
  times === undefined ? null : (
    <p className={quiet}>
      {times === null ? 'Estimated from the distance' : times === 'later' ? 'The timetables of this day aren’t out yet: estimated from the distance' : 'No train or bus in the timetables we know: estimated from the distance'}
    </p>
  );

export function WayRow({ from, to, way, when, problem, ask, times, concert = false }: {
  from: string; to: string; way: Way; when: string; problem: string;
  /** By land only. `concert`: there is one that evening. */
  ask: Ask | null; times: Known; concert?: boolean;
}) {
  const best = ask ? bestOf(listed(times), ask.part, concert) : null;
  const wrong = problem || (best && lateText(best, ask!.part, concert));
  return (
    <Move icon={way.by === 'air' ? <Plane aria-hidden="true" className="h-5 w-5" /> : train} from={from} to={to}>
      {best ? <Timed best={best} times={listed(times)} when={when} euros={way.euros} /> : (
        <>
          <p className={quiet}>{wayText(way)}, {when} · {about(way.euros)}</p>
          {ask && <Guess times={times} />}
        </>
      )}
      {wrong && <p className={problemText}>{wrong}</p>}
    </Move>
  );
}

export function RideRow({ ride, times, rules, onDrop }: { ride: Ride; times: Known; rules: Pick<TripRules, 'rideHours'>; onDrop: (c: TripConcert) => void }) {
  const best = bestRide(ride, listed(times), rules);
  const problem = best ? rideProblem(ride, best, rules) : ride.problem;
  return (
    <Move icon={train} from={ride.from.name} to={ride.to.name}>
      {best ? <Timed best={best} times={listed(times)} when={ride.when} euros={ride.euros} /> : ride.hours !== Infinity && (
        <>
          <p className={quiet}>{rideText(ride.hours)} by train or bus, {ride.when} · {about(ride.euros)}</p>
          <Guess times={times} />
        </>
      )}
      {problem && (
        <div className={problemText}>
          <p>{problem}</p>
          <p className="flex flex-wrap gap-x-4">
            {[ride.after, ride.before].map((c) => <button key={c.id} type="button" onClick={() => onDrop(c)} className={`min-h-[44px] text-left ${link}`}>Go without {c.who}</button>)}
          </p>
        </div>
      )}
    </Move>
  );
}

/** They ask for this link, and so do the maps their ways to the station come from. */
export const TimesFrom = () => (
  <p className={`mt-3 ${quiet}`}>
    Trains and buses from public timetables, by <a href="https://transitous.org/sources/" target="_blank" rel="noopener noreferrer" className={link}>Transitous</a>, with
    data of <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className={link}>OpenStreetMap</a>. Not every line is in them, and they change: look again before you buy a ticket.
  </p>
);
