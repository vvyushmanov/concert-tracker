/** A day of the trip without a flight (#404): that none was found, and the nearest days that have one, each with one press to take it. */
import { AROUND, type DayWithFlight, type End, type OpenFlight } from '@/lib/trips/cheaperDays';
import type { TripDays } from '@/lib/trips/rules';
import { euros } from '@/lib/flights/view';
import { dayText, listed } from '@/lib/trips/view';
import { button } from './styles';

/** `flights`: between which airports, all on the same day. */
export default function NoFlight({ end, flights, near, onTake }: { end: End; flights: OpenFlight[]; near: DayWithFlight[]; onTake: (days: TripDays) => void }) {
  const isOne = flights.length === 1;
  const [from, to] = (['from', 'to'] as const).map((side) => Array.from(new Set(flights.map((f) => f[side]))));
  // Some may not have been looked at: then only those that were are named
  const isEach = !isOne && flights.length === from.length * to.length;
  const name = isEach ? `from ${listed(from)} to ${listed(to)}` : listed(flights.map((f) => `${f.from} → ${f.to}`));
  return (
    <div role="group" aria-label={`Days with a flight ${name}`} className="text-sm">
      <p>No flight {name} found on {dayText(flights[0].day)}{near.length > 0 ? '. The nearest days with one:' : `, nor up to ${AROUND} days earlier or later on a day that suits the trip.`}</p>
      {near.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {near.map(({ day, days, price, flight }) => (
            <button key={day} type="button" onClick={() => onTake(days)} className={button}>{end === 'there' ? 'Leave' : 'Return'} {dayText(day)},{!isOne && ` ${flight.from} → ${flight.to}`} from {euros(Math.round(price))}</button>
          ))}
        </div>
      )}
    </div>
  );
}
