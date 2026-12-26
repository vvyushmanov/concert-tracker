'use client';

/** Below a way of the trip: what there is for it, to choose one and keep it (#357, #358). */
import { useEffect, useRef, useState } from 'react';
import { concertDayKey } from '@/lib/concertDates';
import type { WhyNot } from '@/lib/flights/onSale';
import { euros } from '@/lib/flights/view';
import { daysWithFlight, type End, type Ends } from '@/lib/trips/cheaperDays';
import { flightLink, transitLink } from '@/lib/trips/links';
import type { TripDays } from '@/lib/trips/rules';
import type { Connection, Part } from '@/lib/trips/timetable';
import { atWork, isFlight, journeyText, lateFor, linesOf, priceOf, rideTicket, ticketName, ticketOf, withTicket, type Chosen, type FlightOffer, type InTimeFor, type Ticket, type TicketLeg } from '@/lib/trips/tickets';
import { dayText, plural } from '@/lib/trips/view';
import ByHand, { type NamedWay } from './ByHand';
import { Out, Sellers } from './Chosen';
import NoFlight from './NoFlight';
import { useDayPrices } from './useDayPrices';
import { button, field, problemText, quiet } from './styles';

/** So many flights are shown at first. */
const SHOWN = 6;
/** Two single tickets are suggested when they save so many euros. */
const WORTH_TWO_TICKETS = 10;

/** Between home and a city: `home` and `city` are airports, by their codes. */
export interface ByAir {
  home: string;
  city: string;
  /** CityNormalized.id. */
  cityId: number;
  /** Other days the trip could have for the way there, and back; null: for that it is too late. */
  near: Ends<TripDays[]>;
  onDays: (days: TripDays) => void;
  /** The way back, or there, when that is a flight, too. `concert`: as for a Choice. */
  other: { way: NamedWay; home: string; city: string; concert: InTimeFor | null } | null;
}
export interface Choice {
  way: NamedWay;
  /** "Wien, Austria". */
  places: { from: string; to: string };
  part: Part;
  /** The concert it has to be in time for. */
  concert: InTimeFor | null;
  air: ByAir | null;
  /** The other way between home and the trip. */
  other: NamedWay | null;
  /** Its day is over: nothing new is chosen for it. */
  otherOver: boolean;
  chosen: ReturnType<Chosen['of']>;
  /** What is chosen for the other way. */
  otherTicket: Ticket | null;
  tickets: Ticket[];
  onTickets: (next: Ticket[], text: string) => void;
}

/** `rides`: out of the timetables; `like`: of that day, while those of its own aren't out yet. */
export default function Choose({ choice, rides, like }: { choice: Choice; rides: Connection[]; like: number | null }) {
  const { way, places, part, concert, air, other, otherOver, chosen, otherTicket, tickets, onTickets } = choice;
  const [open, setOpen] = useState<'list' | 'new' | 'edit' | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const ticket = chosen?.ticket ?? null;
  const done = (next: Ticket[], text: string) => {
    onTickets(next, text);
    setOpen(null);
    box.current?.focus(); // the button is gone
  };
  const take = (t: Ticket) => done(withTicket(tickets, t, open === 'edit' ? ticket : null), `${ticketName(t)} ${open === 'edit' ? 'changed' : 'chosen'}`);
  const toggle = (what: 'list' | 'edit') => setOpen(open === what ? null : what);
  const name = `${way.from} → ${way.to}`;
  /** When the other way has a ticket of its own, this one gets one, too, of whatever airline. */
  const alone = (ticket ?? otherTicket)?.legs.length === 1;

  return (
    <div ref={box} tabIndex={-1} role="group" aria-label={`Choose for ${name}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 outline-none">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => toggle('list')} aria-expanded={open === 'list' || open === 'new'} className={button}>{ticket ? 'Choose another' : air ? 'Choose a flight' : 'Choose a train or bus'}</button>
        {ticket && (
          <>
            <button type="button" onClick={() => toggle('edit')} aria-expanded={open === 'edit'} className={button}>{priceOf(ticket) === null ? 'Add its price' : 'Edit'}</button>
            <button type="button" onClick={() => done(tickets.filter((t) => t !== ticket), `${ticketName(ticket)} removed`)} className={button}>Remove</button>
            {isFlight(ticket) && <Sellers key={ticketName(ticket)} ticket={ticket} />}
          </>
        )}
      </div>
      {open && (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 rounded-lg border border-gray-300 bg-white p-3 dark:border-gray-600 dark:bg-gray-800">
          {open === 'list' ? (
            <>
              {air ? <Flights way={way} air={air} concert={concert} alone={alone} isOpen={!ticket && !otherTicket} onTake={take} /> : (
                <>
                  {like !== null && <p className={quiet}>These leave on {dayText(like)}. Your day should be much the same.</p>}
                  {rides.length > 0 && <Rides way={way} rides={rides} concert={concert} like={like} onTake={take} />}
                  <Out href={transitLink(places.from, places.to, way.day, part)}>{rides.length > 0 ? 'More on Google Maps' : 'Search on Google Maps'}</Out>
                </>
              )}
              <button type="button" onClick={() => setOpen('new')} className={`${button} justify-self-start`}>Enter by hand</button>
            </>
          ) : <ByHand key={open} way={way} other={open === 'edit' || !otherOver ? other : null} by={air ? 'air' : 'land'} old={open === 'edit' ? ticket : null} onDone={take} onCancel={() => setOpen(null)} />}
        </div>
      )}
    </div>
  );
}

const row = 'flex items-center gap-3 border-t border-gray-200 py-2 text-sm first:border-t-0 dark:border-gray-700';

function Rides({ way, rides, concert, like, onTake }: { way: NamedWay; rides: Connection[]; concert: InTimeFor | null; like: number | null; onTake: (t: Ticket) => void }) {
  const list = [...rides].sort((a, b) => (a.leaves < b.leaves ? -1 : a.leaves > b.leaves ? 1 : a.door - b.door));
  return (
    <ul aria-label={`Trains and buses from ${way.from} to ${way.to}`}>
      {list.map((c, i) => {
        const late = concert !== null && lateFor({ ...c, day: way.day }, concert);
        return (
          <li key={i} className={row}>
            <div className="min-w-0 flex-1 break-words">
              <p className="tabular-nums">{journeyText(c, 'land')}</p>
              <p className={quiet}>{linesOf(c)}</p>
              {late && <p className={problemText}>{late}</p>}
            </div>
            <button type="button" onClick={() => onTake(rideTicket(c, way, like))} aria-label={`Choose ${c.lines.join(', ')} at ${c.leaves}`} className={`${button} flex-none`}>Choose</button>
          </li>
        );
      })}
    </ul>
  );
}

type Found = { offers: FlightOffer[] } | { why: WhyNot };
const WHY: Record<WhyNot, string> = {
  off: 'Flights can’t be looked up on this server.',
  later: 'Flights for these days aren’t on sale yet.',
  limit: 'No more flights can be looked up here today.',
  failed: 'No answer about flights.',
};
interface Named {
  code: string;
  name: string;
}

/** `alone`: the flight chosen now is for this way only, or that of the other way is. `isOpen`: none is chosen for either. */
function Flights({ way, air, concert, alone, isOpen, onTake }: { way: NamedWay; air: ByAir; concert: InTimeFor | null; alone: boolean; isOpen: boolean; onTake: (t: Ticket) => void }) {
  const { other } = air;
  const isBack = way.end === 'home';
  const [both, setBoth] = useState(other !== null && !alone);
  // Chosen for the other way while this is open: the airports stay
  const [wasAlone, setWasAlone] = useState(alone);
  if (alone !== wasAlone) {
    setWasAlone(alone);
    setBoth(other !== null && !alone);
  }
  const [home, setHome] = useState(air.home);
  const [city, setCity] = useState(air.city);
  const [airports, setAirports] = useState<{ home: Named[]; city: Named[] }>({ home: [], city: [] });
  const [found, setFound] = useState<Record<string, Found>>({});
  const [tries, setTries] = useState(0);
  const [all, setAll] = useState(false);
  const which = useRef<HTMLDivElement>(null);

  // Of one and the same city also the same airport
  const otherCity = other && other.way.start === way.end && other.way.end === way.start ? city : other?.city ?? '';
  const leg = (w: NamedWay, c: string) => ({ from: w.end === 'home' ? c : home, to: w.end === 'home' ? home : c, day: w.day });
  const mine = { way, leg: leg(way, city), concert };
  const others = other && { way: other.way, leg: leg(other.way, otherCity), concert: other.concert };
  const list = both && others ? (isBack ? [others, mine] : [mine, others]) : [mine];
  const legs = list.map(({ leg: l }) => `${l.from}-${l.to}-${concertDayKey(l.day)}`).join(',');

  useEffect(() => {
    const gone = new AbortController();
    fetch(`/api/trips/airports?city=${air.cityId}`, { signal: gone.signal }).then(async (res) => { if (res.ok) setAirports(await res.json()); }).catch(() => {});
    return () => gone.abort();
  }, [air.cityId]);
  useEffect(() => {
    const gone = new AbortController();
    const keep = (answer: Found) => { if (!gone.signal.aborted) setFound((now) => ({ ...now, [legs]: answer })); };
    fetch(`/api/trips/flights?${new URLSearchParams({ legs })}`, { signal: gone.signal })
      .then(async (res) => keep(res.ok ? await res.json() : { why: 'failed' })).catch(() => keep({ why: 'failed' }));
    return () => gone.abort();
  }, [legs, tries]);

  const answer = found[legs];
  const again = () => {
    setFound(({ [legs]: _, ...rest }) => rest);
    setTries(tries + 1);
  };
  const offers = answer && 'offers' in answer ? answer.offers.map((o) => {
    const ticket = ticketOf(o, list.map((l) => l.way));
    const notes = ticket.legs.map((l, i) => { const by = list[i].concert; return by === null ? '' : lateFor(l, by); });
    return { ticket, late: notes.find(Boolean) ?? '', work: ticket.legs.map(atWork) };
  }) : [];
  // The best stay first among those that are in time, and outside working hours
  const rank = (o: (typeof offers)[number]) => (o.late ? 2 : o.work.some(Boolean) ? 1 : 0);
  offers.sort((a, b) => rank(a) - rank(b));

  // Nothing is sold: which days near these have a flight? (#404) And do two single tickets cost less than one for both? Asked
  // only for the flights the page has looked at itself (OtherDays): their prices are there already, others take a paid request each
  const isNothing = answer !== undefined && 'offers' in answer && offers.length === 0;
  const isOwn = isOpen && home === air.home && city === air.city && (!other || (home === other.home && otherCity === other.city));
  const asked = isNothing || (both && offers.length > 0 && isOwn) ? list.flatMap(({ way: w, leg: flight }) => {
    const end: End = w.end === 'home' ? 'back' : 'there';
    const days = air.near[end];
    return days ? [{ end, flight, days }] : [];
  }) : [];
  const months = useDayPrices(asked.map((a) => a.flight));
  const around = asked.map((a) => ({ ...a, month: months.of(a.flight) }));
  const none = !isNothing ? [] : around.flatMap(({ end, flight, days, month }) => {
    const near = month && month !== 'failed' && daysWithFlight(flight, end, days, month.prices);
    return near ? [{ end, flight, near }] : [];
  });
  const singles = !both ? [] : around.flatMap(({ flight, end, month }) => {
    const price = month && month !== 'failed' ? month.prices[concertDayKey(flight.day)] : undefined;
    return price === undefined ? [] : [{ flight, end, price }];
  });
  const together = singles.length === 2 ? singles[0].price + singles[1].price : null;
  const isCheaper = together !== null && offers.length > 0 && together <= Math.min(...offers.map((o) => o.ticket.euros!)) - WORTH_TWO_TICKETS;
  const mineAlone = singles.some((x) => x.end === (isBack ? 'back' : 'there'));
  const onlyThis = () => {
    setBoth(false);
    which.current?.focus(); // the button is gone
  };

  return (
    <>
      {other && (
        <div ref={which} tabIndex={-1} role="group" aria-label="Which flights" className="flex flex-wrap gap-2 outline-none">
          {([[true, 'There and back'], [false, isBack ? 'Only back' : 'Only there']] as const).map(([value, text]) => (
            <button key={text} type="button" aria-pressed={both === value} onClick={() => setBoth(value)} className={`${button} ${both === value ? 'border-blue-700 ring-1 ring-blue-700 dark:border-blue-400 dark:ring-blue-400' : ''}`}>{text}</button>
          ))}
        </div>
      )}
      {(airports.home.length > 1 || airports.city.length > 1) && (
        <div className="grid grid-cols-2 gap-3">
          <Airport name="Home airport" list={airports.home} value={home} onChange={setHome} />
          <Airport name={`Airport for ${isBack ? way.from : way.to}`} list={airports.city} value={city} onChange={setCity} />
        </div>
      )}
      <p role="status" className={quiet}>
        {!answer ? 'Looking for flights. This can take a minute.' : 'why' in answer ? WHY[answer.why] : offers.length === 0 ? 'No flights found for these days.' : `${plural(offers.length, 'flight')} for one person, the best by price and time first.`}
      </p>
      {around.some(({ month }) => month === undefined) && <p className={quiet}>{isNothing ? 'Looking at the days around…' : 'Comparing with single tickets…'}</p>}
      {none.map((n) => <NoFlight key={n.end} {...n} onTake={air.onDays} />)}
      {singles.length > 0 && (isNothing || isCheaper) && (
        <div role="group" aria-label="Single tickets" className="grid justify-items-start gap-2 text-sm">
          {together !== null
            ? <p>Two single tickets, also of different airlines: from about {euros(together)} together.</p>
            : singles.map(({ flight, price }) => <p key={flight.from}>A single ticket {flight.from} → {flight.to} on {dayText(flight.day)}: from about {euros(price)}.</p>)}
          {mineAlone && <button type="button" onClick={onlyThis} className={button}>See the flights {isBack ? 'back' : 'there'} by themselves</button>}
        </div>
      )}
      {around.some(({ month }) => month === 'failed') && <p className={quiet}>{isNothing ? 'The days around could not be looked at.' : 'Single tickets could not be compared.'}<button type="button" onClick={months.retry} className="ml-1 min-h-[44px] px-2 font-medium underline underline-offset-2">Try again</button></p>}
      {answer && 'why' in answer && answer.why === 'failed' && <button type="button" onClick={again} className={`${button} justify-self-start`}>Try again</button>}
      {offers.length > 0 && (
        <ul aria-label={`Flights ${list.map(({ leg: l }) => `${l.from} to ${l.to}`).join(', ')}`}>
          {(all ? offers : offers.slice(0, SHOWN)).map(({ ticket, late, work }, i) => (
            <li key={i} className={row}>
              <div className="grid min-w-0 flex-1 gap-1 break-words">
                <p><b className="font-semibold tabular-nums">{euros(ticket.euros!)}</b>{ticket.name && ` · ${ticket.name}`}</p>
                {ticket.legs.map((l: TicketLeg, j) => (
                  <div key={j}>
                    <p className="tabular-nums">{journeyText(l, 'air')}</p>
                    <p className={quiet}>{linesOf(l)}{work[j] && ' · during working hours'}</p>
                  </div>
                ))}
                {late && <p className={problemText}>{late}</p>}
              </div>
              <button type="button" onClick={() => onTake(ticket)} aria-label={`Choose ${ticketName(ticket)}, ${euros(ticket.euros!)}`} className={`${button} flex-none`}>Choose</button>
            </li>
          ))}
        </ul>
      )}
      {!all && offers.length > SHOWN && <button type="button" onClick={() => setAll(true)} className={`${button} justify-self-start`}>{offers.length - SHOWN} more</button>}
      {answer && <Out href={flightLink(list.map((l) => l.leg))}>Search on Aviasales</Out>}
    </>
  );
}

function Airport({ name, list, value, onChange }: { name: string; list: Named[]; value: string; onChange: (code: string) => void }) {
  const all = list.some((a) => a.code === value) ? list : [{ code: value, name: '' }, ...list];
  return (
    <label className="grid min-w-0 content-end gap-1 text-sm">
      {name}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={field}>
        {all.map((a) => <option key={a.code} value={a.code}>{[a.code, a.name].filter(Boolean).join(', ')}</option>)}
      </select>
    </label>
  );
}
