/** How the price of a saved trip's flights went (#220). */
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { euros } from '@/lib/flights/view';
import { byAir, fareKey, fareNow, type Fare } from '@/lib/trips/fares';
import type { Plan } from '@/lib/trips/rules';
import { dayText } from '@/lib/trips/view';

const quiet = 'text-sm text-gray-600 dark:text-gray-400';

/** `savedAt`: when the trip was. */
export default function FlightPrice({ plan, fare, savedAt, today }: { plan: Plan; fare: Fare | null; savedAt: number; today: number }) {
  const air = byAir(plan);
  if (plan.out <= today || !(air.there || air.back)) return null;
  // Of other days, while the new ones are on their way
  const { prices, looked, live } = fare?.key === fareKey(plan) ? fare : { prices: [], looked: null, live: false };
  const [first, last] = [prices[0], prices[prices.length - 1]];
  const now = fareNow(plan, fare, today);
  const then = first && first.day - savedAt < DAY ? 'when you saved the trip' : first && `on ${dayText(first.day)}`;
  return (
    <section aria-labelledby="fare-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="fare-title" className="text-lg font-semibold">Flight price</h2>
      {now !== null ? (
        <>
          <p className="mt-1 tabular-nums"><b className="font-head text-3xl">{euros(now)}</b> now{first.euros !== now ? `, ${euros(first.euros)} ${then}` : prices.length > 1 ? `, as ${then}` : ''}</p>
          {prices.length > 1 && <Line prices={prices} />}
          <p className={`mt-2 ${quiet}`}>
            {air.there && air.back ? 'There and back' : air.there ? 'The way there' : 'The way back'}, for exactly these days. {live ? 'On sale' : 'What others found lately'}, looked up on {dayText(last.day)}.
          </p>
        </>
      ) : (
        <p className="mt-1">
          {last ? `Last seen on ${dayText(last.day)}: ${euros(last.euros)}. Nothing since.` : looked === null ? 'Not looked up yet for these days.' : 'No flights found for exactly these days yet.'}{' '}
          <span className={quiet}>It is looked up again until you leave.</span>
        </p>
      )}
    </section>
  );
}

const [WIDTH, HEIGHT, EDGE] = [300, 60, 6];

/** A price holds until the next one is known: steps, not slopes. */
function Line({ prices }: Pick<Fare, 'prices'>) {
  const [first, last] = [prices[0], prices[prices.length - 1]];
  const all = prices.map((p) => p.euros);
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const x = (day: number) => ((day - first.day) / (last.day - first.day)) * WIDTH;
  const y = (n: number) => (high === low ? HEIGHT / 2 : EDGE + ((high - n) / (high - low)) * (HEIGHT - 2 * EDGE));
  const path = prices.map((p, i) => (i === 0 ? `M0 ${y(p.euros)}` : `H${x(p.day)}V${y(p.euros)}`)).join('');
  return (
    <>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={`From ${euros(first.euros)} to ${euros(last.euros)}, between ${euros(low)} and ${euros(high)}`} className="mt-3 h-16 w-full text-red-600 dark:text-red-400">
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <p className={`flex justify-between ${quiet}`}><span>{dayText(first.day)}</span><span>{dayText(last.day)}</span></p>
    </>
  );
}
