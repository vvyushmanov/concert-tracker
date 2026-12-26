'use client';

/** A ticket entered by hand (#358): one no source has, or a chosen one with another time or its price. */
import { useId, useState, type FormEvent } from 'react';
import { parseTicket, priceOf, type Stretch, type Ticket } from '@/lib/trips/tickets';
import { dayText } from '@/lib/trips/view';
import { PriceField, priceIn, typed, usePrices } from './Prices';
import { button, field, problemText } from './styles';

/** A way of the trip, with the names its row has. */
export interface NamedWay extends Stretch {
  from: string;
  to: string;
}
interface Leg {
  lines: string;
  leaves: string;
  arrives: string;
  nextDay: boolean;
  from: string;
  to: string;
}
const EMPTY: Leg = { lines: '', leaves: '', arrives: '', nextDay: false, from: '', to: '' };

/** `other`: the way back, or there, which may be on the same ticket. `old`: what is changed. */
export default function ByHand({ way, other, by: guess, old, onDone, onCancel }: {
  way: NamedWay; other: NamedWay | null; by: Ticket['by']; old: Ticket | null; onDone: (ticket: Ticket) => void; onCancel: () => void;
}) {
  const [by, setBy] = useState(old?.by ?? guess);
  const [legs, setLegs] = useState<Leg[]>(old?.legs.map((l) => ({ ...l, lines: l.lines.join(', '), nextDay: l.nights > 0 })) ?? [EMPTY]);
  const { usual, used } = usePrices();
  const [price, setPrice] = useState(() => typed(old && priceOf(old), usual));
  const [href, setHref] = useState(old?.link ?? '');
  const [wrong, setWrong] = useState(false);
  const id = useId();
  // Of a ticket for both ways the first is the way there
  const both = other ? [way, other].sort((a, b) => a.day - b.day || (a.start === 'home' ? -1 : 1)) : [way];
  const ways = legs.length > 1 ? both : [way];
  const change = (i: number, next: Partial<Leg>) => setLegs(legs.map((l, j) => (i === j ? { ...l, ...next } : l)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ticket = parseTicket({
      by, euros: null, price: priceIn(price), link: href.trim() || null, name: by === old?.by ? old.name : null,
      legs: legs.map((l, i) => {
        const was = old?.legs[i];
        const nights = l.nextDay ? Math.max(1, was?.nights ?? 1) : 0;
        const same = was && was.leaves === l.leaves && was.arrives === l.arrives && was.nights === nights;
        const lines = l.lines.split(',').map((s) => s.trim()).filter(Boolean);
        const sameLines = was && was.lines.join() === lines.join();
        return {
          start: ways[i].start, end: ways[i].end, day: ways[i].day, leaves: l.leaves, arrives: l.arrives, nights, from: l.from, to: l.to, lines,
          minutes: same ? was.minutes : null, changes: sameLines ? was.changes : null,
          // With its price alone it is still one of another day; whoever gives it other times has looked
          ...(same && sameLines && was.like !== undefined && { like: was.like }),
        };
      }),
    });
    if (ticket?.price) used(ticket.price.currency);
    if (ticket) onDone(ticket);
    else setWrong(true);
  };

  return (
    <form onSubmit={submit} aria-label="Enter by hand" className="grid gap-3">
      <fieldset className="flex flex-wrap gap-x-5">
        <legend className="sr-only">By</legend>
        {([['land', 'Train or bus'], ['air', 'Flight']] as const).map(([value, text]) => (
          <label key={value} className="inline-flex min-h-[44px] items-center gap-2 text-sm"><input type="radio" name={`${id}by`} checked={by === value} onChange={() => setBy(value)} className="h-4 w-4" />{text}</label>
        ))}
        {other && !old && (
          <label className="inline-flex min-h-[44px] items-center gap-2 text-sm">
            <input type="checkbox" checked={legs.length > 1} onChange={(e) => setLegs(e.target.checked ? (ways[0] === both[0] ? [legs[0], EMPTY] : [EMPTY, legs[0]]) : [legs[both.indexOf(way)]])} className="h-4 w-4" />
            One ticket for {both[0].from} → {both[0].to} and back
          </label>
        )}
      </fieldset>
      {legs.map((l, i) => (
        <fieldset key={wayName(ways[i])} className="grid grid-cols-2 gap-x-3 gap-y-2">
          <legend className="mb-1 text-sm font-medium">{wayName(ways[i])}</legend>
          <Field name="Leaves"><input type="time" required value={l.leaves} onChange={(e) => change(i, { leaves: e.target.value })} className={field} /></Field>
          <Field name="Arrives"><input type="time" required value={l.arrives} onChange={(e) => change(i, { arrives: e.target.value })} className={field} /></Field>
          <label className="col-span-2 inline-flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={l.nextDay} onChange={(e) => change(i, { nextDay: e.target.checked })} className="h-4 w-4" />Arrives the next day</label>
          <Field name="Number" wide><input value={l.lines} maxLength={120} placeholder={by === 'air' ? 'TP 1234' : 'RJX 52'} onChange={(e) => change(i, { lines: e.target.value })} className={field} /></Field>
          <Field name={by === 'air' ? 'From, airport' : 'From, station'}><input value={l.from} maxLength={100} onChange={(e) => change(i, { from: e.target.value })} className={field} /></Field>
          <Field name={by === 'air' ? 'To, airport' : 'To, station'}><input value={l.to} maxLength={100} onChange={(e) => change(i, { to: e.target.value })} className={field} /></Field>
        </fieldset>
      ))}
      <PriceField name="Price" value={price} onChange={setPrice} />
      <Field name="Link"><input type="url" value={href} maxLength={2000} placeholder="https://" onChange={(e) => setHref(e.target.value)} className={field} /></Field>
      {wrong && <p role="alert" className={problemText}>That can’t be kept. A link has to begin with https://, and a number has at most 60 letters.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="min-h-[44px] rounded-lg bg-blue-700 px-4 text-sm font-medium text-white hover:bg-blue-800">{old ? 'Save' : 'Choose it'}</button>
        <button type="button" onClick={onCancel} className={button}>Cancel</button>
      </div>
    </form>
  );
}
const wayName = (w: NamedWay): string => `${w.from} → ${w.to}, ${dayText(w.day)}`;
const Field = ({ name, wide, children }: { name: string; wide?: boolean; children: React.ReactNode }) => <label className={`grid min-w-0 gap-1 text-sm ${wide ? 'col-span-2' : ''}`}>{name}{children}</label>;
