'use client';

/**
 * A plan and all one can change of it (#216): how long, day by day, on a map, and what it costs. The page
 * keeps the plan: in its address while it is in the making, on the server once it is saved (#217).
 */
import { Fragment, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Pin } from 'lucide-react';
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { planHref, type Address, type OpenPlan } from '@/lib/trips/address';
import { otherDaysFor } from '@/lib/trips/cheaperDays';
import { costsOf } from '@/lib/trips/costs';
import { nearConcerts, type NearConcert } from '@/lib/trips/nearDays';
import type { Fare } from '@/lib/trips/fares';
import type { TripData } from '@/lib/trips/load';
import { canBe, daysOf, heldBy, LENGTH_NAME, missed, moveDays, overlap, visasFor, type Plan, type Swap, type TripConcert, type TripDays, type Version } from '@/lib/trips/rules';
import { about, citiesOf, dayText, daysText, factsText, listed, missedText, nowhereText, plural, plusTickets } from '@/lib/trips/view';
import { atLeast, EASY } from '@/lib/trips/visas';
import DayStrip from '@/app/components/DayStrip';
import { priceOf, type Ticket } from '@/lib/trips/tickets';
import { leftOut, type PaidStay } from '@/lib/trips/stays';
import { AirportsProvider } from './Airports';
import Costs from './Costs';
import OtherDays from './OtherDays';
import NearConcerts from './NearConcerts';
import Days from './Days';
import { PricesProvider } from './Prices';
import Stays from './Stays';
import Visas from './Visas';
import VisaTag from './VisaTag';
import New from './[id]/New';

/** What the page keeps of a trip: the plan, what is chosen for its ways (#358), and what was paid for housing (#391). */
export interface Draft {
  plan: Address;
  tickets: Ticket[];
  stays: PaidStay[];
}

const RouteMap = dynamic(() => import('./RouteMap'), { ssr: false, loading: () => <div className="h-64 rounded-xl bg-gray-200 dark:bg-gray-800 lg:h-72" /> });

const stepper = 'grid h-11 w-11 place-items-center rounded-lg border border-gray-300 hover:bg-gray-50 disabled:opacity-40 disabled:hover:bg-transparent dark:border-gray-600 dark:hover:bg-gray-700';
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

interface PlanEditorProps {
  trip: TripData;
  /** The plan as the page keeps it, and what is open of it. */
  address: Address;
  open: OpenPlan;
  /** `text`: what the change did. */
  onChange: (next: Address, text: string) => void;
  tickets: Ticket[];
  onTickets: (next: Ticket[], text: string) => void;
  stays: PaidStay[];
  onStays: (next: PaidStay[], text: string) => void;
  /** Something that didn't work, for the page to say. */
  onProblem: (text: string) => void;
  /** The concerts around a new must are on their way: until then a version may lack the best of them. */
  loading: boolean;
  /** Of a saved trip: the versions are behind this, and a concert the plan has no place for stays in the trip until it is taken out. */
  saved?: {
    id: number;
    showVersions: boolean;
    onShowVersions: (show: boolean) => void;
    /** The price of its flights (#220). */
    fare: Fare | null;
    /** Concerts that are new for it, and one the user doesn't want in it. */
    fresh: number[];
    onTurnDown: (concert: TripConcert) => void;
  };
  /** Below the days. */
  children?: ReactNode;
}

export default function PlanEditor({ trip, address, open, onChange, tickets, onTickets, stays, onStays, onProblem, loading, saved, children }: PlanEditorProps) {
  const { concerts, rules, home } = trip;
  const { must, versions: list, length, plan, moved } = open;

  const change = (next: { must?: TripConcert[]; length?: Version['length']; plan?: Plan; without?: { id: number } }, text: string) => {
    const now = next.plan ?? plan!;
    const [picks, musts] = [now.picks, next.must ?? must].map((list) => list.map((c) => c.id));
    if (saved) {
      const seen = [...plan!.picks.map((c) => c.id), next.without?.id];
      picks.push(...address.picks.filter((id) => !seen.includes(id) && !picks.includes(id)));
      musts.push(...address.must.filter((id) => !seen.includes(id)));
    }
    const { out, back } = now;
    // As it is opened then: a concert that was put off may fit again
    const opened = { out, back, picks: heldBy({ out, back }, concerts.filter((c) => picks.includes(c.id))) };
    onChange({ must: musts.filter((id) => picks.includes(id)), length: next.length ?? length, days: { out, back }, picks }, withLeftOut(text, { plan: opened, tickets }));
  };
  const choose = (next: Ticket[], text: string) => onTickets(next, withLeftOut(text, { plan: plan!, tickets: next }));
  /** Said next to Undo: money was spent on it. */
  const withLeftOut = (text: string, after: { plan: Plan; tickets: Ticket[] }) => {
    const gone = plan ? leftOut({ plan, tickets }, after, rules, stays) : [];
    return gone.length > 0 ? `${text}. No longer in the plan: ${listed(gone)}` : text;
  };
  const pick = (v: Version) => v.plan && change({ length: v.length, plan: v.plan }, `${LENGTH_NAME[v.length]}: ${daysText(v.plan)}`);
  const drop = (c: TripConcert) => change({ plan: { ...plan!, picks: plan!.picks.filter((p) => p !== c) } }, `${c.who} taken out`);
  const add = ({ concert, picks, gone }: Swap) =>
    change({ plan: { ...plan!, picks } }, `${concert.who} ${gone.length > 0 ? `instead of ${listed(gone.map((g) => g.who))}` : 'added'}${saved && concert.status === 'NONE' ? ', and marked Interested' : ''}`);
  const addNear = ({ concert, plan: next }: NearConcert) =>
    change({ plan: next }, `${concert.who} added: ${daysText(next)}${saved && concert.status === 'NONE' ? ', and marked Interested' : ''}`);
  const pin = (c: TripConcert) =>
    change({ must: must.includes(c) ? must.filter((m) => m !== c) : [...must, c] }, must.includes(c) ? `${c.who} is no must any more` : `${c.who} is a must: the versions are built around it`);
  const shift = (days: TripDays) => {
    const next = moveDays(plan!, days);
    const gone = plan!.picks.length - next.picks.length;
    change({ plan: next }, gone > 0 ? `${daysText(days)}: ${plural(gone, 'concert no longer fits', 'concerts no longer fit')}` : daysText(days));
  };

  const cards = list.length > 0 && (
    <div role="group" aria-label="How long" aria-busy={loading} className="mt-4 grid gap-3 md:grid-cols-3">
      {list.map((v) => <VersionCard key={v.length} version={v} chosen={plan && v.length === length ? plan : null} rules={plan && v.length === length ? { ...rules, tickets, stays } : rules} loading={loading} onPick={() => pick(v)} />)}
    </div>
  );
  const near = (end: 'there' | 'back') => plan && otherDaysFor(plan, end, { ...rules, tickets, stays }, true);
  const others = plan ? trip.trips.filter((t) => t.id !== saved?.id && overlap(t, plan)) : [];
  /** On a phone what is to be done about them is far below. */
  const visas = plan ? visasFor(plan, rules).filter((v) => !atLeast(v.state, EASY)) : [];
  const away = plan ? missed(plan, rules.going) : [];
  const pinIcon = <Pin aria-label="the pin" className="inline h-4 w-4 align-text-bottom" />;
  const countries = [...(plan?.picks ?? []).map((c) => c.city.country), trip.currencies.home ?? ''];
  // Until one is entered here
  const usual = [...tickets.map(priceOf), ...stays.map((s) => s.price)].findLast((p) => p !== null)?.currency ?? 'EUR';
  return (
    <PricesProvider countries={countries} own={trip.currencies.own} usual={usual} rates={rules.rates} onProblem={onProblem}><AirportsProvider>
      {saved ? (
        <details open={saved.showVersions} onToggle={(e) => saved.onShowVersions(e.currentTarget.open)} className="mt-3">
          <summary className={`inline-flex min-h-[44px] cursor-pointer items-center text-sm font-medium ${link}`}>Shorter or longer</summary>
          {cards || <p className="mt-1 text-sm">Press {pinIcon} on a concert you must see: then there are other versions of the trip around it.</p>}
        </details>
      ) : cards}

      {plan && (
        <div className={`${saved ? 'mt-3' : 'mt-6'} grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]`}>
          <div className="min-w-0">
            {visas.length > 0 && (
              <p className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm lg:hidden">
                {visas.map((v) => <Fragment key={v.entry.area}><b className="font-semibold">{v.entry.name}</b><VisaTag visa={v} /></Fragment>)}
                <a href="#visas-title" className={`inline-flex min-h-[44px] items-center ${link}`}>More</a>
              </p>
            )}
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              <Stepper name="Leave" day={plan.out} earlier={canBe({ ...plan, out: plan.out - DAY }, plan, rules)} later={canBe({ ...plan, out: plan.out + DAY }, plan, rules)} onStep={(n) => shift({ out: plan.out + n * DAY, back: plan.back })} />
              <Stepper name="Return" day={plan.back} earlier={canBe({ ...plan, back: plan.back - DAY }, plan, rules)} later={canBe({ ...plan, back: plan.back + DAY }, plan, rules)} onStep={(n) => shift({ out: plan.out, back: plan.back + n * DAY })} />
            </div>
            <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
              {factsText(plan)}. {saved ? 'Every change is saved at once.' : <>Press {pinIcon} on a concert you must see: {cards ? 'the versions above are built around it' : 'then there are other versions of the trip around it'}.</>}
            </p>
            <OtherDays plan={plan} rules={rules} tickets={tickets} stays={stays} onTake={shift} />
            {others.length > 0 && (
              <p className="mt-3 break-words text-red-700 dark:text-red-400">
                You have {others.length > 1 ? 'other trips' : 'another trip'} on these days: {others.map((t, i) => <Fragment key={t.id}>{i > 0 && ', '}<Link href={`/trips/${t.id}`} className="underline underline-offset-2">{t.name}</Link> ({daysText(t)})</Fragment>)}.
              </p>
            )}
            {away.length > 0 && <p className="mt-3 text-red-700 dark:text-red-400">{missedText(away)}</p>}
            {moved.map((c) => (
              <div key={c.id} className="mt-3">
                {c.who} is on {dayText(c.day)} now and no longer fits this trip.{' '}
                {saved ? (
                  <span className="flex flex-wrap gap-x-4">
                    {c.day > rules.today && <Link href={planHref({ must: [c.id], length: null, days: null, picks: [] })} className={`inline-flex min-h-[44px] items-center ${link}`}>Plan around it</Link>}
                    <button type="button" onClick={() => change({ without: c }, `${c.who} taken out`)} className={`min-h-[44px] ${link}`}>Take it out</button>
                  </span>
                ) : (
                  <button type="button" onClick={() => onChange({ must: [c.id], length: null, days: null, picks: [] }, `Around ${c.who}`)} className={link}>Plan around it</button>
                )}
              </div>
            ))}
            {trip.nowhere.filter((c) => address.picks.includes(c.id)).map((c) => (
              <div key={c.id} className="mt-3">
                {nowhereText(c)}.{' '}
                {saved && <button type="button" onClick={() => change({ without: c }, `${c.who} taken out`)} className={`min-h-[44px] ${link}`}>Take it out</button>}
              </div>
            ))}
            {saved && <New plan={plan} concerts={concerts} rules={rules} fresh={saved.fresh} onAdd={add} onTurnDown={saved.onTurnDown} />}
            <NearConcerts list={nearConcerts(concerts, plan, { ...rules, tickets, stays, fare: saved?.fare }, saved ? moved : [])} plan={plan} onAdd={addNear} />
            <Days plan={plan} must={must} concerts={concerts} rules={rules} home={home} tickets={tickets} onTickets={choose} near={{ there: near('there'), back: near('back') }} onDays={shift} onDrop={drop} onAdd={add} onPin={pin} />
          </div>
          <div className="grid min-w-0 content-start gap-4">
            {plan.picks.length > 0 && <RouteMap cities={plan.picks.map((c) => c.city)} home={home} />}
            <Visas plan={plan} trip={trip} />
            <Stays plan={plan} concerts={trip.concerts} rules={rules} tickets={tickets} paid={stays} onPaid={onStays} />
            <Costs plan={plan} rules={rules} fare={saved?.fare} tickets={tickets} stays={stays} />
            {children}
          </div>
        </div>
      )}
    </AirportsProvider></PricesProvider>
  );
}

function Stepper({ name, day, earlier, later, onStep }: { name: string; day: number; earlier: boolean; later: boolean; onStep: (days: 1 | -1) => void }) {
  return (
    <div role="group" aria-label={name} className="flex items-center gap-2">
      <span className="w-12 text-sm text-gray-600 dark:text-gray-400">{name}</span>
      <button type="button" className={stepper} disabled={!earlier} onClick={() => onStep(-1)} aria-label={`${name} a day earlier`}><ChevronLeft aria-hidden="true" className="h-5 w-5" /></button>
      <b className="w-24 text-center tabular-nums">{dayText(day)}</b>
      <button type="button" className={stepper} disabled={!later} onClick={() => onStep(1)} aria-label={`${name} a day later`}><ChevronRight aria-hidden="true" className="h-5 w-5" /></button>
    </div>
  );
}

const card = 'grid content-start gap-2 rounded-xl border-2 bg-white p-4 text-left dark:bg-gray-800';

/** `chosen`: the plan as it is now, if it is this version, changed by hand or not. Pressing it again takes the changes back. */
function VersionCard({ version, chosen, rules, loading, onPick }: { version: Version; chosen: Plan | null; rules: Parameters<typeof costsOf>[1]; loading: boolean; onPick: () => void }) {
  const shown = chosen ?? version.plan;
  const name = <b className="font-semibold">{LENGTH_NAME[version.length]}</b>;
  if (!shown) {
    return (
      <div className={`${card} border-transparent text-sm`}>
        {name}
        <span className="text-gray-600 dark:text-gray-400">{version.no}.</span>
      </div>
    );
  }
  const costs = costsOf(shown, rules);
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={loading || !version.plan}
      aria-pressed={chosen !== null}
      className={`${card} ${chosen ? 'border-blue-700 dark:border-blue-400' : 'border-transparent hover:border-gray-300 dark:hover:border-gray-600'} ${loading ? 'animate-pulse motion-reduce:animate-none' : ''}`}
    >
      <span>{name}<span className="text-sm text-gray-600 dark:text-gray-400"> · {daysText(shown)}</span></span>
      <DayStrip out={shown.out} back={shown.back} busy={shown.picks.flatMap(daysOf)} />
      <span className="text-sm">
        <b className="text-lg tabular-nums">{about(costs.total)}{plusTickets(costs.unpriced.length)}</b> · {plural(shown.picks.length, 'concert')}
        {shown.picks.length > 0 && ` · ${citiesOf(shown.picks).join(', ')}`}
      </span>
    </button>
  );
}
