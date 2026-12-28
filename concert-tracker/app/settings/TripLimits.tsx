'use client';

/** Settings: what a trip may be like (#216). Saved as soon as it is chosen, as the home city above it. */
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Shapes } from '@/app/components/Waiting';
import OwnCurrencies from './OwnCurrencies';
import { DAYS_OPTIONS, MAX_NIGHT_EUROS, RIDE_OPTIONS, type TripLimits as Limits } from '@/lib/trips/rules';

const field = 'mt-1.5 min-h-[44px] w-full rounded-md border border-gray-300 bg-white px-3 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 sm:w-auto';
const label = 'block text-sm font-semibold text-gray-700 dark:text-gray-300';
const DAYS_TEXT: Record<number, string> = { 9: '9 days, two weekends', 16: '16 days, three weekends' };

/** `settled`: what is above this section has its full height. */
export default function TripLimits({ settled, onLoaded }: { settled: boolean; onLoaded: () => void }) {
  const router = useRouter();
  const [limits, setLimits] = useState<Limits | null>(null);
  const [night, setNight] = useState('');
  const [currencies, setCurrencies] = useState<string[] | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  /** Back to a plan shows it with the new limits. "Saved." waits for that: Next.js drops a refresh when one goes back during it. */
  const [refreshing, startRefresh] = useTransition();

  useEffect(() => {
    const get = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))));
    Promise.all([get('/api/settings/trips'), get('/api/settings/currencies')])
      .then(([l, own]: [Limits, { currencies: string[] }]) => {
        setLimits(l);
        setNight(String(l.nightEuros));
        setCurrencies(own.currencies);
      })
      .catch(() => setMessage({ error: true, text: "Couldn't load your limits. Reload the page." }))
      .finally(onLoaded);
  }, [onLoaded]);
  // The link on a plan leads here. Both sections load on their own, so it is scrolled to once neither moves it any more
  const there = limits !== null && settled;
  useEffect(() => {
    if (there && window.location.hash === '#trips') document.getElementById('trips')?.scrollIntoView();
  }, [there]);

  const save = async (change: Partial<Limits>) => {
    const before = limits!;
    const next = { ...before, ...change };
    setLimits(next);
    setMessage(null);
    const r = await fetch('/api/settings/trips', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) }).catch(() => null);
    if (r?.ok) {
      setMessage({ error: false, text: 'Saved.' });
      return startRefresh(() => router.refresh());
    }
    setLimits(before);
    setNight(String(before.nightEuros));
    setMessage({ error: true, text: "Couldn't save. Try again." });
  };
  const saveNight = () => {
    const euros = Math.round(Number(night));
    if (night.trim() === '' || !(euros >= 0 && euros <= MAX_NIGHT_EUROS)) {
      setMessage({ error: true, text: `A night costs from 0 to ${MAX_NIGHT_EUROS} euros.` });
      return;
    }
    setNight(String(euros));
    if (euros !== limits!.nightEuros) save({ nightEuros: euros });
  };

  return (
    <section id="trips" aria-labelledby="trips-title" className="mb-6 rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
      <h2 id="trips-title" className="text-lg font-semibold">Trips</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">&ldquo;Plan a trip&rdquo; on a concert keeps to these. A trip of a few days is offered only for a flight that is &ldquo;closer to home&rdquo;, as you set it above.</p>
      {!limits && !message && <div className="mt-4"><Shapes rows={3} className="h-16">Loading your limits…</Shapes></div>}
      {limits && (
        <div className="mt-4 grid gap-5">
          <div>
            <label htmlFor="ride-hours" className={label}>The longest ride by train or bus between two cities</label>
            <select id="ride-hours" value={limits.rideHours} onChange={(e) => save({ rideHours: Number(e.target.value) })} className={field}>
              {RIDE_OPTIONS.map((h) => <option key={h} value={h}>{h} h</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="max-days" className={label}>The longest trip</label>
            <select id="max-days" value={limits.maxDays} onChange={(e) => save({ maxDays: Number(e.target.value) })} className={field}>
              {DAYS_OPTIONS.map((d) => <option key={d} value={d}>{DAYS_TEXT[d]}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="night-euros" className={label}>What you usually pay for a night, in euros</label>
            <input
              id="night-euros" type="number" inputMode="numeric" min={0} max={MAX_NIGHT_EUROS} value={night} className={`${field} sm:w-32`}
              onChange={(e) => setNight(e.target.value)} onBlur={saveNight} onKeyDown={(e) => e.key === 'Enter' && saveNight()}
            />
          </div>
          {currencies && <OwnCurrencies stored={currencies} field={field} label={label} />}
        </div>
      )}
      <p role="status" className={`text-sm ${message ? 'mt-3' : ''} ${message?.error ? 'text-red-700 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'}`}>{!refreshing && message?.text}</p>
    </section>
  );
}
