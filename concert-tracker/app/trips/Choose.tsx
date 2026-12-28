'use client';

/** Below a way of the trip: what there is for it, to choose one and keep it (#357, #358). */
import { useEffect, useRef, useState } from 'react';
import Waiting from '@/app/components/Waiting';
import { concertDayKey } from '@/lib/concertDates';
import type { WhyNot } from '@/lib/flights/onSale';
import { euros } from '@/lib/flights/view';
import { codesOf, costOf, pairsOf, type NamedAirport } from '@/lib/trips/airportPairs';
import { daysWithFlight, type End, type Ends } from '@/lib/trips/cheaperDays';
import { flightLink, transitLink } from '@/lib/trips/links';
import type { TripDays } from '@/lib/trips/rules';
import type { Connection, Part } from '@/lib/trips/timetable';
import { atWork, isFlight, journeyText, lateFor, linesOf, priceOf, rideTicket, ticketName, ticketOf, withTicket, type Chosen, type InTimeFor, type Ticket, type TicketLeg } from '@/lib/trips/tickets';
import { dayText, plural } from '@/lib/trips/view';
import { PickAirports, useAirports } from './Airports';
import ByHand, { type NamedWay } from './ByHand';
import { Out, Sellers } from './Chosen';
import NoFlight from './NoFlight';
import { useDayPrices } from './useDayPrices';
import { useFlights } from './useFlights';
import { button, problemText, quiet } from './styles';

/** So many flights are shown at first. */
const SHOWN = 6;
/** And so many more with each press: with the first ones all of one pair of airports. */
const MORE = 24;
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
  const { onOpen } = useAirports();
  const end: End | null = air && (way.end === 'home' ? 'back' : 'there');
  useEffect(() => (end ? onOpen(end, () => {
    setOpen('list');
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: 'center' });
  }) : undefined), [end, onOpen]);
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

const WHY: Record<WhyNot, string> = {
  off: 'Flights can’t be looked up on this server.',
  later: 'Flights for these days aren’t on sale yet.',
  limit: 'No more flights can be looked up here today.',
  failed: 'No answer about flights.',
};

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
  const picked = useAirports();
  /** Those there are to choose from; undefined until they are here. */
  const [airports, setAirports] = useState<{ home: NamedAirport[]; city: NamedAirport[] } | 'failed'>();
  const [shown, setShown] = useState(SHOWN);
  const top = useRef<HTMLDivElement>(null);
  const focusTop = () => top.current?.focus(); // the button is gone

  useEffect(() => {
    const gone = new AbortController();
    const keep = (next: typeof airports) => { if (!gone.signal.aborted) setAirports(next); };
    fetch(`/api/trips/airports?city=${air.cityId}`, { signal: gone.signal }).then(async (res) => keep(res.ok ? await res.json() : 'failed')).catch(() => keep('failed'));
    return () => gone.abort();
  }, [air.cityId]);

  const lists = airports === undefined || airports === 'failed' ? { home: [], city: [] } : airports;
  const [pickedHome, pickedCity] = [picked.home, picked.city[air.cityId]];
  const homes = codesOf(pickedHome, air.home, lists.home);
  const cities = codesOf(pickedCity, air.city, lists.city);
  // All of them: which are these?
  const isReady = airports !== undefined || (pickedHome !== 'all' && pickedCity !== 'all');
  const pairs = isReady ? pairsOf(homes, cities) : [];
  const isSome = (codes: string[], list: NamedAirport[]) => list.some((a) => !codes.includes(a.code));
  const hasMore = isSome(homes, lists.home) || isSome(cities, lists.city);

  // Of one and the same city also the same airport
  const isSameCity = other !== null && other.way.start === way.end && other.way.end === way.start;
  const leg = (w: NamedWay, home: string, c: string) => ({ from: w.end === 'home' ? c : home, to: w.end === 'home' ? home : c, day: w.day });
  const kmOf = (list: NamedAirport[], code: string) => list.find((a) => a.code === code)?.km ?? 0;
  const searches = pairs.flatMap(({ home, city }) => {
    const [kmHome, kmCity] = [kmOf(lists.home, home), kmOf(lists.city, city)];
    const mine = { way, leg: leg(way, home, city), concert, km: kmHome + kmCity };
    const others = other && { way: other.way, leg: leg(other.way, home, isSameCity ? city : other.city), concert: other.concert,
      // From another city it is the same in all of them: it needn't count
      km: kmHome + (isSameCity ? kmCity : 0) };
    const list = both && others ? (isBack ? [others, mine] : [mine, others]) : [mine];
    // Home from another city it may be the airport there
    if (list.some(({ leg: l }) => l.from === l.to)) return [];
    return [{ home, city, list, km: list.reduce((sum, l) => sum + l.km, 0), key: list.map(({ leg: l }) => `${l.from}-${l.to}-${concertDayKey(l.day)}`).join(',') }];
  });
  const several = searches.length > 1;
  const { of, retry } = useFlights(searches.map((s) => s.key));

  const answers = searches.map((s) => ({ ...s, answer: of(s.key) }));
  const waiting = answers.filter((a) => a.answer === undefined).length;
  const isWaiting = !isReady || waiting > 0;
  const looked = answers.filter((a) => a.answer && 'offers' in a.answer);
  /** Those without an answer, by why. */
  const missing = (Object.keys(WHY) as WhyNot[]).flatMap((why) => {
    const list = answers.filter((a) => a.answer && 'why' in a.answer && a.answer.why === why);
    return list.length > 0 ? [{ why, list }] : [];
  });
  const onlyWhy = !isWaiting && looked.length === 0 && missing.length === 1 ? missing[0].why : null;

  const offers = answers.flatMap(({ answer, list, km, key }) => (answer && 'offers' in answer ? answer.offers.map((o, n) => {
    const ticket = ticketOf(o, list.map((l) => l.way));
    const notes = ticket.legs.map((l, i) => { const by = list[i].concert; return by === null ? '' : lateFor(l, by); });
    // With its key a button stays that of its flight when more flights come in
    return { key: `${key} ${n}`, ticket, list, late: notes.find(Boolean) ?? '', work: ticket.legs.map(atWork), cost: costOf(o, km) };
  }) : []));
  // The best stay first among those that are in time, and outside working hours
  const rank = (o: (typeof offers)[number]) => (o.late ? 2 : o.work.some(Boolean) ? 1 : 0);
  offers.sort((a, b) => rank(a) - rank(b) || a.cost - b.cost);

  // Nothing is sold: which days near these have a flight? (#404) And do two single tickets cost less than one for both? Asked
  // only for the flights the page has looked at itself (OtherDays): their prices are there already, others take a paid request each
  const isNothing = !isWaiting && looked.length > 0 && offers.length === 0;
  const isOwn = isOpen && searches.length === 1 && searches[0].home === air.home && searches[0].city === air.city && (!other || (air.home === other.home && (!isSameCity || air.city === other.city)));
  const asked = isNothing || (both && offers.length > 0 && isOwn) ? looked.flatMap(({ list }) => list).flatMap(({ way: w, leg: flight }, i, all) => {
    const end: End = w.end === 'home' ? 'back' : 'there';
    const days = air.near[end];
    // With trips home from another city its flight is in each search
    return days && all.findIndex((o) => o.leg.from === flight.from && o.leg.to === flight.to) === i ? [{ end, flight, days }] : [];
  }) : [];
  const months = useDayPrices(asked.map((a) => a.flight));
  const around = asked.map((a) => ({ ...a, month: months.of(a.flight) }));
  const ends = (['there', 'back'] as const).map((end) => {
    const list = around.filter((a) => a.end === end);
    return { end, list, known: list.flatMap(({ flight, month }) => (month && month !== 'failed' ? [{ flight, prices: month.prices }] : [])) };
  });
  const none = !isNothing ? [] : ends.flatMap(({ end, list, known }) => {
    const near = list.every((a) => a.month !== undefined) && daysWithFlight(known, end, list[0]?.days ?? []);
    return near ? [{ end, flights: known.map((k) => k.flight), near }] : [];
  });
  /** The cheapest one there, and back. */
  const singles = !both ? [] : ends.flatMap(({ end, known }) => known.flatMap(({ flight, prices }) => {
    const price = prices[concertDayKey(flight.day)];
    return price === undefined ? [] : [{ flight, end, price }];
  }).sort((a, b) => a.price - b.price).slice(0, 1));
  const together = singles.length === 2 ? singles[0].price + singles[1].price : null;
  const isCheaper = together !== null && offers.length > 0 && together <= Math.min(...offers.map((o) => o.ticket.euros!)) - WORTH_TWO_TICKETS;
  const mineAlone = singles.some((x) => x.end === (isBack ? 'back' : 'there'));
  const wayText = ({ from, to }: { from: string; to: string }) => `${from} → ${to}`;
  const onlyText = isBack ? 'Only back' : 'Only there';
  const cityName = isBack ? way.from : way.to;
  const best = offers[0]?.list ?? searches[0]?.list;

  return (
    <>
      <div ref={top} tabIndex={-1} role="group" aria-label="Which flights" className="grid min-w-0 gap-3 outline-none">
        {other && (
          <div className="flex flex-wrap gap-2">
            {([[true, 'There and back'], [false, onlyText]] as const).map(([value, text]) => (
              <button key={text} type="button" aria-pressed={both === value} onClick={() => setBoth(value)} className={`${button} ${both === value ? 'border-blue-700 ring-1 ring-blue-700 dark:border-blue-400 dark:ring-blue-400' : ''}`}>{text}</button>
            ))}
          </div>
        )}
        {(lists.home.length > 1 || lists.city.length > 1) && (
          <div className="grid items-start gap-2 sm:grid-cols-2">
            <PickAirports name="Home airports" list={lists.home} codes={homes} own={air.home} onPick={picked.pickHome} />
            <PickAirports name={`Airports for ${cityName}`} list={lists.city} codes={cities} own={air.city} onPick={(next) => picked.pickCity(air.cityId, next)} />
          </div>
        )}
        {hasMore && <button type="button" onClick={() => { picked.pickAll(air.cityId); focusTop(); }} className={`${button} justify-self-start`}>Look at all airports</button>}
        {airports === 'failed' && <p className={quiet}>Which other airports there are could not be loaded.</p>}
      </div>
      <p role="status" className={quiet}>
        {isWaiting ? (
          <Waiting isSaid={false} steps={several ? { done: searches.length - waiting, of: searches.length, text: `${searches.length - waiting} of ${searches.length} pairs of airports looked at.` } : undefined}>
            Looking for flights. This can take a minute.
          </Waiting>
        ) : searches.length === 0 ? (pairs.length > 0 ? `One of these flights would end where it begins. Choose another airport${both ? `, or ${onlyText.toLowerCase()}` : ''}.` : 'Choose an airport on each side.') : onlyWhy ? WHY[onlyWhy] : offers.length === 0 ? 'No flights found for these days.' : `${plural(offers.length, 'flight')} for one person, the best by price and time first.`}
      </p>
      {!onlyWhy && missing.map(({ why, list }) => <p key={why} className={quiet}>{WHY[why]} Not looked at: {list.map(({ home, city }) => (isBack ? `${city} → ${home}` : `${home} → ${city}`)).join(', ')}.</p>)}
      {around.some(({ month }) => month === undefined) && <Waiting>{isNothing ? 'Looking at the days around…' : 'Comparing with single tickets…'}</Waiting>}
      {none.map((n) => <NoFlight key={n.end} {...n} onTake={air.onDays} />)}
      {singles.length > 0 && (isNothing || isCheaper) && (
        <div role="group" aria-label="Single tickets" className="grid justify-items-start gap-2 text-sm">
          {together !== null
            ? <p>Two single tickets{several && `, ${singles.map((x) => wayText(x.flight)).join(' and ')}`}, also of different airlines: from about {euros(together)} together.</p>
            : singles.map(({ flight, price }) => <p key={flight.from}>A single ticket {wayText(flight)} on {dayText(flight.day)}: from about {euros(price)}.</p>)}
          {mineAlone && <button type="button" onClick={() => { setBoth(false); focusTop(); }} className={button}>See the flights {isBack ? 'back' : 'there'} by themselves</button>}
        </div>
      )}
      {around.some(({ month }) => month === 'failed') && <p className={quiet}>{isNothing ? 'The days around could not be looked at.' : 'Single tickets could not be compared.'}<button type="button" onClick={months.retry} className="ml-1 min-h-[44px] px-2 font-medium underline underline-offset-2">Try again</button></p>}
      {!isWaiting && missing.some((m) => m.why === 'failed') && <button type="button" onClick={retry} className={`${button} justify-self-start`}>Try again</button>}
      {offers.length > 0 && (
        <ul aria-label={several ? `Flights from ${way.from} to ${way.to}${both ? ' and back' : ''}` : `Flights ${best.map(({ leg: l }) => `${l.from} to ${l.to}`).join(', ')}`}>
          {offers.slice(0, shown).map(({ key, ticket, late, work }) => (
            <li key={key} className={row}>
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
      {offers.length > shown && <button type="button" onClick={() => setShown(shown + MORE)} className={`${button} justify-self-start`}>{Math.min(MORE, offers.length - shown)} more</button>}
      {best && !isWaiting && <Out href={flightLink(best.map((l) => l.leg))}>{several ? `Search ${wayText(best[0].leg)} on Aviasales` : 'Search on Aviasales'}</Out>}
    </>
  );
}
