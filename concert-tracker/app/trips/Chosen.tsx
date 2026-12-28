'use client';

/** A flight, a train or a bus the user chose for a way (#358): what it is, and where a flight is sold. */
import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import Waiting from '@/app/components/Waiting';
import { concertDayKey } from '@/lib/concertDates';
import type { WhyNot } from '@/lib/flights/onSale';
import type { Seller } from '@/lib/flights/sources';
import { moneyText } from '@/lib/currencies';
import { euros } from '@/lib/flights/view';
import { flightLink } from '@/lib/trips/links';
import { journeyText, likeText, linesOf, priceOf, type Ticket, type TicketLeg } from '@/lib/trips/tickets';
import type { Known } from '@/lib/trips/timetable';
import { usePrices } from './Prices';
import { button, link, problemText, quiet } from './styles';

/** `known`: what the timetables have for its way. */
export function ChosenText({ ticket, leg, known }: { ticket: Ticket; leg: TicketLeg; known: Known | undefined }) {
  const like = likeText(leg, known);
  const price = priceOf(ticket);
  const { rates } = usePrices();
  return (
    <>
      <p className="text-sm tabular-nums">{journeyText(leg, ticket.by)}{price && <> · <b className="font-semibold">{moneyText(price, rates)}</b>{ticket.legs.length > 1 && ' for both ways'}</>}</p>
      <p className={quiet}>{[linesOf(leg), ticket.name].filter(Boolean).join(' · ')}</p>
      {like && <p className={problemText}>{like}</p>}
      <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm">
        <span className="rounded bg-green-100 px-1.5 py-0.5 text-xs font-medium text-green-900 dark:bg-green-900/60 dark:text-green-100">Chosen</span>
        {ticket.link && <Out href={ticket.link}>Your link</Out>}
      </p>
    </>
  );
}

export const Out = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className={`inline-flex min-h-[44px] items-center gap-1.5 text-sm ${link}`}>{children}<ExternalLink aria-hidden="true" className="h-3.5 w-3.5 flex-none" /></a>
);

/** Asked for only when somebody presses: each time costs a request. */
export function Sellers({ ticket }: { ticket: Ticket }) {
  const [found, setFound] = useState<{ sellers: Seller[] } | { why: WhyNot } | 'asking' | null>(null);
  const legs = ticket.legs.map((l) => ({ from: l.from, to: l.to, day: l.day }));
  const look = async () => {
    setFound('asking');
    const query = new URLSearchParams({
      legs: legs.map((l) => `${l.from}-${l.to}-${concertDayKey(l.day)}`).join(','),
      lines: ticket.legs.map((l) => l.lines.join('+')).join(','),
    });
    try {
      const res = await fetch(`/api/trips/flights/sellers?${query}`);
      setFound(res.ok ? await res.json() : { why: 'failed' });
    } catch {
      setFound({ why: 'failed' });
    }
  };
  if (found === null) return <button type="button" onClick={look} className={button}>Where to buy</button>;
  const sellers = found !== 'asking' && 'sellers' in found ? found.sellers : [];
  return (
    <div className="basis-full">
      <p role="status" className={quiet}>
        {found === 'asking' ? <Waiting isSaid={false}>Looking for who sells it. This can take a minute.</Waiting> : sellers.length > 0 ? 'Sold by:' : 'sellers' in found ? 'We don’t find these flights on sale any more.' : 'We can’t look up who sells it at the moment.'}
      </p>
      {sellers.length > 0 && (
        <ul aria-label="Where to buy" className="flex flex-wrap gap-x-5">
          {sellers.map((s, i) => <li key={i}><Out href={s.href}>{s.name}{s.euros !== null && `, ${euros(s.euros)}`}{s.leg !== null && (s.leg === 0 ? ', there only' : ', back only')}</Out></li>)}
        </ul>
      )}
      {found !== 'asking' && sellers.length === 0 && <Out href={flightLink(legs)}>Search on Aviasales</Out>}
    </div>
  );
}
