/** A day of the trip without a flight (#404): that none was found, and the nearest days that have one, each with one press to take it. */
import { AROUND, type DayWithFlight, type End, type OpenFlight } from '@/lib/trips/cheaperDays';
import type { TripDays } from '@/lib/trips/rules';
import { euros } from '@/lib/flights/view';
import { dayText } from '@/lib/trips/view';
import { button } from './styles';

export default function NoFlight({ end, flight, near, onTake }: { end: End; flight: OpenFlight; near: DayWithFlight[]; onTake: (days: TripDays) => void }) {
  const name = `${flight.from} → ${flight.to}`;
  return (
    <div role="group" aria-label={`Days with a flight ${name}`} className="text-sm">
      <p>No flight {name} found on {dayText(flight.day)}{near.length > 0 ? '. The nearest days with one:' : `, nor up to ${AROUND} days earlier or later on a day that suits the trip.`}</p>
      {near.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {near.map(({ day, days, price }) => (
            <button key={day} type="button" onClick={() => onTake(days)} className={button}>{end === 'there' ? 'Leave' : 'Return'} {dayText(day)}, from {euros(Math.round(price))}</button>
          ))}
        </div>
      )}
    </div>
  );
}
