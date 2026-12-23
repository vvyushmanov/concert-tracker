'use client';

/**
 * A trip in the making (#216): how long, day by day, on a map, and what it costs. The plan is in the
 * address, so a reload and Back keep it; each change is written there and can be undone once.
 */
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, ChevronLeft, ChevronRight, Pin, X } from 'lucide-react';
import { DAY_SECONDS as DAY } from '@/lib/concertDates';
import { daysNeeded, openPlan, planHref, readAddress, type Address } from '@/lib/trips/address';
import { costsOf } from '@/lib/trips/costs';
import type { TripData } from '@/lib/trips/load';
import { dayCount, daysOf, LENGTH_NAME, missed, moveDays, versions, type Plan, type Swap, type TripConcert, type TripDays, type Version } from '@/lib/trips/rules';
import { about, citiesOf, dayText, daysText, factsText, listed, missedText, plural } from '@/lib/trips/view';
import DayStrip from '@/app/components/DayStrip';
import Costs from './Costs';
import Days from './Days';

const RouteMap = dynamic(() => import('./RouteMap'), { ssr: false, loading: () => <div className="h-64 rounded-xl bg-gray-200 dark:bg-gray-800 lg:h-72" /> });

const stepper = 'grid h-11 w-11 place-items-center rounded-lg border border-gray-300 hover:bg-gray-50 disabled:opacity-40 disabled:hover:bg-transparent dark:border-gray-600 dark:hover:bg-gray-700';

export default function PlanClient({ trip }: { trip: TripData }) {
  const { concerts, rules, home, loaded } = trip;
  const router = useRouter();
  const query = useSearchParams();
  const [address, setAddress] = useState<Address>(() => readAddress(query));
  /** What the last change did, and the plan before it. */
  const [undo, setUndo] = useState<{ text: string; before: Address } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  /** The concerts around a new must are on their way: until then a version may lack the best of them. */
  const [loading, startLoading] = useTransition();

  /** The versions around the same concerts are worked out once: a phone needs a moment for them. */
  const around = useMemo(() => {
    const known = new Map<string, Version[]>();
    return (must: TripConcert[]) => {
      if (must.length === 0) return [];
      const key = must.map((c) => c.id).join();
      const list = known.get(key) ?? versions(concerts, rules, must);
      known.set(key, list);
      return list;
    };
  }, [concerts, rules]);
  const { must, versions: list, length, plan, moved } = useMemo(() => openPlan(address, concerts, rules, around), [address, concerts, rules, around]);

  const show = (next: Address) => {
    setAddress(next);
    const url = planHref(next);
    const wanted = concerts.filter((c) => next.must.includes(c.id));
    const need = daysNeeded(wanted, next.days, rules.today);
    // Days nobody has loaded yet: from the server. Otherwise the address alone changes, unless an
    // answer is on its way: that one would put its own address back.
    if (loading || need.out < loaded.out || need.back > loaded.back) startLoading(() => router.replace(url, { scroll: false }));
    else window.history.replaceState(null, '', url);
  };
  // Next.js begins to follow window.history a moment after the page takes taps: a change made in
  // between is written again, or Back would lead to the plan before it (as in app/useConcertUrl.ts).
  useEffect(() => {
    const timer = setTimeout(() => window.history.replaceState(null, '', window.location.href));
    return () => clearTimeout(timer);
  }, []);

  const change = (next: { must?: TripConcert[]; length?: Version['length']; plan?: Plan }, text: string) => {
    const now = next.plan ?? plan!;
    const picks = now.picks.map((c) => c.id);
    setUndo({ text, before: address });
    show({ must: (next.must ?? must).map((c) => c.id).filter((id) => picks.includes(id)), length: next.length ?? length, days: { out: now.out, back: now.back }, picks });
  };
  const pick = (v: Version) => v.plan && change({ length: v.length, plan: v.plan }, `${LENGTH_NAME[v.length]}: ${daysText(v.plan)}`);
  const drop = (c: TripConcert) => change({ plan: { ...plan!, picks: plan!.picks.filter((p) => p !== c) } }, `${c.who} taken out`);
  const add = ({ concert, picks, gone }: Swap) =>
    change({ plan: { ...plan!, picks } }, gone.length > 0 ? `${concert.who} instead of ${listed(gone.map((g) => g.who))}` : `${concert.who} added`);
  const pin = (c: TripConcert) =>
    change({ must: must.includes(c) ? must.filter((m) => m !== c) : [...must, c] }, must.includes(c) ? `${c.who} is no must any more` : `${c.who} is a must: the versions are built around it`);
  const shift = (days: TripDays) => {
    const next = moveDays(plan!, days);
    const gone = plan!.picks.length - next.picks.length;
    change({ plan: next }, gone > 0 ? `${daysText(days)}: ${plural(gone, 'concert no longer fits', 'concerts no longer fit')}` : daysText(days));
  };
  const goBack = () => {
    show(undo!.before);
    setUndo(null);
    title.current?.focus(); // the button is gone
  };

  const first = must[0];
  const away = plan ? missed(plan, rules.going) : [];
  const heading = must.length > 0 ? `Trip around ${listed(must.map((c) => c.who))}` : plan ? `Trip ${daysText(plan)}` : 'Plan a trip';
  return (
    <div className="min-h-page bg-gray-50 pb-24 pt-4 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:pt-6">
      <div className="page-column">
        {first && (
          <Link href={`/concerts/${first.id}`} className="-ml-1 inline-flex min-h-[44px] items-center gap-1.5 px-1 text-sm font-medium text-blue-700 hover:underline dark:text-blue-400">
            <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
            The concert
          </Link>
        )}
        <h1 ref={title} tabIndex={-1} className="break-words text-4xl font-bold outline-none">{heading}</h1>
        {must.length > 0 && <p className="mt-1 text-gray-600 dark:text-gray-400">{must.map((c) => `${c.city.name}, ${dayText(c.day)}`).join(' · ')}</p>}

        {list.length > 0 && (
          <div role="group" aria-label="How long" aria-busy={loading} className="mt-4 grid gap-3 md:grid-cols-3">
            {list.map((v) => <VersionCard key={v.length} version={v} chosen={plan && v.length === length ? plan : null} rules={rules} loading={loading} onPick={() => pick(v)} />)}
          </div>
        )}
        {!plan && list.length === 0 && <p className="mt-4">Nothing is left of this plan: its concerts are over, or the source doesn’t have them any more.</p>}

        {plan && (
          <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0">
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                <Stepper name="Leave" day={plan.out} earlier={canBe({ ...plan, out: plan.out - DAY }, plan, rules)} later={canBe({ ...plan, out: plan.out + DAY }, plan, rules)} onStep={(n) => shift({ out: plan.out + n * DAY, back: plan.back })} />
                <Stepper name="Return" day={plan.back} earlier={canBe({ ...plan, back: plan.back - DAY }, plan, rules)} later={canBe({ ...plan, back: plan.back + DAY }, plan, rules)} onStep={(n) => shift({ out: plan.out, back: plan.back + n * DAY })} />
              </div>
              <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
                {factsText(plan)}. Press <Pin aria-label="the pin" className="inline h-4 w-4 align-text-bottom" /> on a concert you must see: the versions above are built around it.
              </p>
              {away.length > 0 && <p className="mt-3 text-red-700 dark:text-red-400">{missedText(away)}</p>}
              {moved.map((c) => (
                <p key={c.id} className="mt-3">
                  {c.who} is on {dayText(c.day)} now and no longer fits this trip. <button type="button" onClick={() => show({ must: [c.id], length: null, days: null, picks: [] })} className="text-blue-700 underline underline-offset-2 dark:text-blue-400">Plan around it</button>
                </p>
              ))}
              <Days plan={plan} must={must} concerts={concerts} rules={rules} home={home} onDrop={drop} onAdd={add} onPin={pin} />
            </div>
            <div className="grid min-w-0 content-start gap-4">
              {plan.picks.length > 0 && <RouteMap cities={plan.picks.map((c) => c.city)} home={home} />}
              <Costs plan={plan} rules={rules} home={home} />
            </div>
          </div>
        )}
      </div>

      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--bar-bottom)+0.75rem)] z-30 flex justify-center px-4">
        {undo && (
          <div className="pointer-events-auto flex max-w-full items-center gap-1 rounded-xl bg-gray-900 pl-4 text-sm text-white shadow-lg ring-1 ring-white/20 dark:bg-gray-700">
            <span className="min-w-0 py-2">{undo.text}</span>
            <button type="button" onClick={goBack} className="min-h-[44px] flex-none px-3 font-semibold underline underline-offset-2">Undo</button>
            <button type="button" onClick={() => setUndo(null)} aria-label="Close" className="grid h-11 w-10 flex-none place-items-center"><X aria-hidden="true" className="h-4 w-4" /></button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Not in the past, a night at least, and no longer than the user's limit; a trip that is longer already may get shorter, one that has begun may end earlier or later. */
function canBe(next: TripDays, now: TripDays, rules: TripData['rules']): boolean {
  return (next.out > rules.today || next.out === now.out) && next.back > Math.max(next.out, rules.today) && (dayCount(next) <= rules.maxDays || dayCount(next) < dayCount(now));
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
function VersionCard({ version, chosen, rules, loading, onPick }: { version: Version; chosen: Plan | null; rules: TripData['rules']; loading: boolean; onPick: () => void }) {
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
        <b className="text-lg tabular-nums">{about(costsOf(shown, rules).total)}</b> · {plural(shown.picks.length, 'concert')}
        {shown.picks.length > 0 && ` · ${citiesOf(shown.picks).join(', ')}`}
      </span>
    </button>
  );
}
