'use client';

/** Where one sleeps on the trip (#391): where to look for a bed for the nights in each city, and what the user paid. */
import { useRef, useState, type FormEvent } from 'react';
import { bedSites } from '@/lib/concertLinks';
import { moneyText } from '@/lib/currencies';
import { euros } from '@/lib/flights/view';
import type { Plan, TripConcert, TripRules } from '@/lib/trips/rules';
import type { Ticket } from '@/lib/trips/tickets';
import { looseStays, MAX_STAYS, nightsOf, paidFor, placeOf, staysOf, withStay, type PaidStay, type StayInPlan } from '@/lib/trips/stays';
import { about, daysText, plural } from '@/lib/trips/view';
import { Out } from './Chosen';
import { PriceField, priceIn, typed, usePrices } from './Prices';
import { button, problemText, quiet } from './styles';

interface StaysProps {
  plan: Plan;
  /** All the app knows of: a price may be for a city the plan has no more. */
  concerts: TripConcert[];
  rules: TripRules;
  /** What is chosen for its ways: a night on the way needs no bed. */
  tickets: Ticket[];
  paid: PaidStay[];
  /** `text`: what the change did. */
  onPaid: (next: PaidStay[], text: string) => void;
}

export default function Stays({ plan, concerts, rules, tickets, paid, onPaid }: StaysProps) {
  const { rates } = usePrices();
  const stays = staysOf(plan, { ...rules, tickets });
  const loose = looseStays(stays, paid);
  const nameOf = (id: number) => concerts.find((c) => c.city.key === id)?.city.name ?? 'another city';
  if (stays.length === 0 && loose.length === 0) return null;
  return (
    <section aria-labelledby="stays-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="stays-title" className="text-lg font-semibold">Where to stay</h2>
      {loose.length > 0 && (
        <ul aria-label="Prices for nights that are not in this plan" className="mt-3 grid gap-2">
          {loose.map((s) => (
            <li key={`${s.city} ${s.from} ${s.to}`} className="flex items-center gap-3 rounded-xl border border-amber-600 bg-amber-50 p-3 text-sm dark:border-amber-500 dark:bg-amber-950/40">
              <p className="min-w-0 flex-1 break-words"><b className="font-semibold">{nameOf(s.city)}</b>, {daysText({ out: s.from, back: s.to })}, {moneyText(s.price, rates)}: the trip has no such nights there any more, so this isn’t in the sum.</p>
              <button type="button" onClick={() => onPaid(withStay(paid, s, null), 'Price of housing removed')} aria-label={`Remove the price for ${nameOf(s.city)}, ${daysText({ out: s.from, back: s.to })}`} className={`${button} flex-none`}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <ul className="mt-1 divide-y divide-gray-200 dark:divide-gray-700">
        {stays.map((s) => <Stay key={`${s.city} ${s.from} ${s.to}`} stay={s} rules={rules} paid={paid} onPaid={onPaid} />)}
      </ul>
    </section>
  );
}

function Stay({ stay, rules, paid, onPaid }: Omit<StaysProps, 'plan' | 'concerts' | 'tickets'> & { stay: StayInPlan }) {
  const { rates, usual, used } = usePrices();
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const price = paidFor(stay, paid)?.price ?? null;
  const nights = nightsOf(stay);
  const { name } = stay.place;
  const done = (next: PaidStay[], text: string) => {
    onPaid(next, text);
    setOpen(false);
    row.current?.focus(); // the button is gone
  };
  return (
    <li ref={row} tabIndex={-1} aria-label={`${name}, ${daysText({ out: stay.from, back: stay.to })}`} className="grid min-w-0 gap-1 py-3 outline-none">
      <p className="break-words"><b className="font-semibold">{name}</b> <span className={quiet}>{daysText({ out: stay.from, back: stay.to })}, {plural(nights, 'night')}</span></p>
      <p className="text-sm tabular-nums">
        {price ? <><b className="font-semibold">{moneyText(price, rates)}</b> <span className={quiet}>your price</span></> : <>{about(nights * rules.nightEuros)} <span className={quiet}>at your usual {euros(rules.nightEuros)} a night</span></>}
      </p>
      {stay.to > rules.today && (
        <p className="flex flex-wrap gap-x-4">
          {bedSites(placeOf(stay), { from: Math.max(stay.from, rules.today), to: stay.to }).map((s) => <Out key={s.name} href={s.href}><span className="sr-only">Housing in {name} on </span>{s.name}</Out>)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`${price ? 'Change' : 'Enter'} the price for ${name}`} className={button}>{price ? 'Change the price' : 'Enter the price'}</button>
        {price && <button type="button" onClick={() => done(withStay(paid, stay, null), `Price of housing in ${name} removed`)} aria-label={`Remove the price for ${name}`} className={button}>Remove</button>}
      </div>
      {open && <Price start={typed(price, usual)} nights={nights} full={!price && paid.length >= MAX_STAYS} onDone={(next) => { used(next.currency); done(withStay(paid, stay, next), `Housing in ${name}: ${moneyText(next, rates)}`); }} onCancel={() => setOpen(false)} />}
    </li>
  );
}

/** `full`: the trip keeps no more of them. */
function Price({ start, nights, full, onDone, onCancel }: { start: ReturnType<typeof typed>; nights: number; full: boolean; onDone: (price: NonNullable<ReturnType<typeof priceIn>>) => void; onCancel: () => void }) {
  const [value, setValue] = useState(start);
  const [wrong, setWrong] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const price = priceIn(value);
    if (price && !full) onDone(price);
    else setWrong(true);
  };
  return (
    <form onSubmit={submit} aria-label="The price of housing" className="mt-2 grid gap-3 rounded-lg border border-gray-300 p-3 dark:border-gray-600">
      <PriceField name={nights === 1 ? 'Your part, one night' : `Your part, all ${nights} nights`} value={value} onChange={setValue} required />
      {wrong && <p role="alert" className={problemText}>{full ? `A trip keeps ${MAX_STAYS} prices of housing. Remove one that is for other nights first.` : 'That is no price we can keep.'}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="min-h-[44px] rounded-lg bg-blue-700 px-4 text-sm font-medium text-white hover:bg-blue-800">Save</button>
        <button type="button" onClick={onCancel} className={button}>Cancel</button>
      </div>
    </form>
  );
}
