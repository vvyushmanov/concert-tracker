/** The ways of a plan, there, back and in between: by the timetable where there is one (#222), else as estimated. */
import type { ReactNode } from 'react';
import { Plane, TrainFront } from 'lucide-react';
import Waiting from '@/app/components/Waiting';
import type { Ride, TripConcert, TripRules, Way } from '@/lib/trips/rules';
import { bestOf, bestRide, connectionText, lateText, linesText, rideProblem, type Ask, type Connection, type Known } from '@/lib/trips/timetable';
import { lateFor, type InTimeFor } from '@/lib/trips/tickets';
import { about, dayText, plural, rideText, wayText } from '@/lib/trips/view';
import { ChosenText } from './Chosen';
import Choose, { type Choice } from './Choose';
import { link, problemText, quiet } from './styles';

const train = <TrainFront aria-hidden="true" className="h-5 w-5" />;

/** undefined: being asked for. */
export const listed = (known: Known | undefined): Connection[] => (Array.isArray(known?.times) ? known.times : []);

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

function Timed({ best, others, euros, like }: { best: Connection; others: number; euros: number; like: number | null }) {
  return (
    <>
      <p className="text-sm tabular-nums">{connectionText(best)} <span className="text-gray-600 dark:text-gray-400">· {about(euros)}</span></p>
      <p className={quiet}>{linesText(best)}{others > 0 && ` · ${plural(others, 'other')}`}</p>
      {like !== null && <p className={quiet}>As on {dayText(like)}: the timetables of this day aren’t out yet</p>}
    </>
  );
}

const Guess = ({ known }: { known: Known | undefined }) =>
  known === undefined ? <Waiting>Looking at the timetables…</Waiting> : (
    <p className={quiet}>
      {known.times === null ? 'Estimated from the distance' : known.times === 'later' ? 'The timetables of this day aren’t out yet: estimated from the distance' : 'No train or bus in the timetables we know: estimated from the distance'}
    </p>
  );

/** `choice`: null when the day is over. */
interface RowProps {
  known: Known | undefined;
  chosen: Choice['chosen'];
  choice: Choice | null;
  /** The concert it has to be in time for. */
  inTimeFor: InTimeFor | null;
}
const iconOf = (by: 'air' | 'land'): ReactNode => (by === 'air' ? <Plane aria-hidden="true" className="h-5 w-5" /> : train);

export function WayRow({ from, to, way, when, problem, ask, known, concert = false, chosen, choice, inTimeFor }: RowProps & {
  from: string; to: string; way: Way; when: string; problem: string;
  /** By land only. `concert`: there is one that evening. */
  ask: Ask | null; concert?: boolean;
}) {
  const list = listed(known);
  const like = known?.like ?? null;
  const best = ask ? bestOf(list, ask.part, concert) : null;
  const wrong = chosen ? inTimeFor !== null && lateFor(chosen.leg, inTimeFor) : problem || (best && lateText(best, ask!.part, concert));
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <Move icon={iconOf(chosen?.ticket.by ?? way.by)} from={from} to={to}>
        {chosen ? <ChosenText {...chosen} known={known} /> : best ? <Timed best={best} others={list.length - 1} euros={way.euros} like={like} /> : (
          <>
            <p className={quiet}>{wayText(way)}, {when} · {about(way.euros)}</p>
            {ask && <Guess known={known} />}
          </>
        )}
        {wrong && <p className={problemText}>{wrong}</p>}
      </Move>
      {choice && <Choose choice={choice} rides={list} like={like} />}
    </div>
  );
}

export function RideRow({ ride, known, rules, onDrop, chosen, choice, inTimeFor }: RowProps & { ride: Ride; rules: Pick<TripRules, 'rideHours'>; onDrop: (c: TripConcert) => void }) {
  const list = listed(known);
  const like = known?.like ?? null;
  const best = bestRide(ride, list, rules);
  const problem = chosen ? inTimeFor !== null && lateFor(chosen.leg, inTimeFor) : best ? rideProblem(ride, best, rules) : ride.problem;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <Move icon={iconOf(chosen?.ticket.by ?? 'land')} from={ride.from.name} to={ride.to.name}>
        {chosen ? <ChosenText {...chosen} known={known} /> : best ? <Timed best={best} others={list.length - 1} euros={ride.euros} like={like} /> : ride.hours !== Infinity && (
          <>
            <p className={quiet}>{rideText(ride.hours)} by train or bus, {ride.when} · {about(ride.euros)}</p>
            <Guess known={known} />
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
      {choice && <Choose choice={choice} rides={list} like={like} />}
    </div>
  );
}

/** They ask for this link, and so do the maps their ways to the station come from. */
export const TimesFrom = () => (
  <p className={`mt-3 ${quiet}`}>
    Trains and buses from public timetables, by <a href="https://transitous.org/sources/" target="_blank" rel="noopener noreferrer" className={link}>Transitous</a>, with
    data of <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className={link}>OpenStreetMap</a>. Not every line is in them, and they change: look again before you buy a ticket.
  </p>
);
