'use client';

/**
 * A trip in the making (#216). The plan is in the address, so a reload and Back keep it; each change is
 * written there and can be undone once. "Save trip" makes it one of the user's trips (#217).
 */
import { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { Busy } from '@/app/components/Waiting';
import { daysNeeded, planHref, readAddress, writeAddress, type Address } from '@/lib/trips/address';
import { costsOf } from '@/lib/trips/costs';
import type { TripData } from '@/lib/trips/load';
import type { Plan } from '@/lib/trips/rules';
import { about, dayText, daysText, listed, plural, tripName, plusTickets } from '@/lib/trips/view';
import Bottom from '../Bottom';
import { looseStays, parseStays, staysOf, type PaidStay } from '@/lib/trips/stays';
import { chosenFor, parseTickets, type Ticket } from '@/lib/trips/tickets';
import PlanEditor, { type Draft } from '../PlanEditor';
import { send } from '../send';
import { usePlan } from '../usePlan';
import { carryOver } from '../useRefresh';

/** What is chosen isn't in the address: it would be too long. A tab keeps it for the plan in it, and for the
 *  user: another one may sign in there. */
const keysOf = (userId: string) => ({ tickets: `plan-tickets ${userId}`, stays: `plan-stays ${userId}` });
const keptAs = (key: string): unknown => JSON.parse(sessionStorage.getItem(key) ?? '[]');
function keep(key: string, list: unknown[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Then a reload forgets them
  }
}

export default function PlanClient({ trip, userId }: { trip: TripData; userId: string }) {
  const keys = keysOf(userId);
  const { concerts, rules, loaded } = trip;
  const router = useRouter();
  const query = useSearchParams();
  const [address, setAddress] = useState<Address>(() => readAddress(query));
  /** What the last change did, and the plan before it. */
  const [undo, setUndo] = useState<{ text: string; before: Draft } | null>(null);
  /** Said until it is closed; then the undo is there again. */
  const [problem, setProblem] = useState('');
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [stays, setStays] = useState<PaidStay[]>([]);
  const [saving, setSaving] = useState<'no' | 'yes' | 'failed'>('no');
  const title = useRef<HTMLHeadingElement>(null);
  const [loading, startLoading] = useTransition();
  const open = usePlan(trip, address);
  const { must, plan } = open;

  const show = (next: Address) => {
    setAddress(next);
    const url = planHref(next);
    const wanted = concerts.filter((c) => next.must.includes(c.id));
    const need = daysNeeded(wanted, next, rules.today);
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

  useEffect(() => {
    if (!plan) return;
    try {
      const kept = parseTickets(keptAs(keys.tickets)) ?? [];
      const paid = parseStays(keptAs(keys.stays)) ?? [];
      const { loose } = chosenFor(plan, rules, kept);
      // One for other nights only because of the ticket that is chosen now stays
      const gone = looseStays([...staysOf(plan, { ...rules, tickets: kept }), ...staysOf(plan, rules)], paid);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the server doesn't know them
      setTickets(kept.filter((t) => !loose.includes(t)));
      setStays(paid.filter((s) => !gone.includes(s)));
    } catch {
      // Not kept in this browser
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once: those of another plan aren't for this one
  }, []);
  const choose = (next: Ticket[]) => {
    setTickets(next);
    keep(keys.tickets, next);
  };
  const pay = (next: PaidStay[]) => {
    setStays(next);
    keep(keys.stays, next);
  };
  /** As it is now. */
  const draft: Draft = { plan: address, tickets, stays };

  const change = (next: Address, text: string) => {
    setUndo({ text, before: draft });
    show(next);
  };
  const goBack = () => {
    show(undo!.before.plan);
    choose(undo!.before.tickets);
    pay(undo!.before.stays);
    setUndo(null);
    title.current?.focus(); // the button is gone
  };

  const save = async (plan: Plan) => {
    setSaving('yes');
    const wanted = { must: must.map((c) => c.id), length: null, days: { out: plan.out, back: plan.back }, picks: plan.picks.map((c) => c.id) };
    const answer = await send('', 'POST', { name: tripName(plan), plan: writeAddress(wanted), tickets, stays });
    if (!answer?.ok) return setSaving('failed');
    sessionStorage.removeItem(keys.tickets);
    sessionStorage.removeItem(keys.stays);
    const { id, marked } = answer.body;
    carryOver({ text: `Saved to your trips${marked > 0 ? `. ${plural(marked, 'concert')} marked Interested` : ''}` });
    router.replace(`/trips/${id}`);
  };

  const first = must[0];
  const costs = plan && costsOf(plan, { ...rules, tickets, stays });
  const heading = must.length > 0 ? `Trip around ${listed(must.map((c) => c.who))}` : plan ? `Trip ${daysText(plan)}` : 'Plan a trip';
  return (
    <div className="min-h-page bg-gray-50 pb-40 pt-4 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:pt-6">
      <div className="page-column">
        {first && (
          <Link href={`/concerts/${first.id}`} className="-ml-1 inline-flex min-h-[44px] items-center gap-1.5 px-1 text-sm font-medium text-blue-700 hover:underline dark:text-blue-400">
            <ArrowLeft aria-hidden="true" className="h-4 w-4 flex-none" />
            The concert
          </Link>
        )}
        <h1 ref={title} tabIndex={-1} className="break-words text-4xl font-bold outline-none">{heading}</h1>
        {must.length > 0 && <p className="mt-1 text-gray-600 dark:text-gray-400">{must.map((c) => `${c.city.name}, ${dayText(c.day)}`).join(' · ')}</p>}
        {!plan && open.versions.length === 0 && <p className="mt-4">Nothing is left of this plan: its concerts are over, or the source doesn’t have them any more.</p>}
        <PlanEditor trip={trip} address={address} open={open} onChange={change} tickets={tickets} onTickets={(next, text) => { setUndo({ text, before: draft }); choose(next); }} stays={stays} onStays={(next, text) => { setUndo({ text, before: draft }); pay(next); }} onProblem={setProblem} loading={loading} />
      </div>

      <Bottom
        message={saving === 'failed' ? { text: 'The trip is not saved. Try again in a moment.', onClose: () => setSaving('no') }
          : problem ? { text: problem, onClose: () => setProblem('') }
          : undo && { text: undo.text, button: 'Undo', onPress: goBack, onClose: () => setUndo(null) }}
      >
        {plan && (
          <div className="pointer-events-auto border-t border-gray-300 bg-white dark:border-gray-700 dark:bg-gray-800">
            <div className="page-column flex items-center justify-between gap-3 py-2">
              <p className="min-w-0 text-sm">
                <b className="text-lg tabular-nums">{about(costs!.total)}{plusTickets(costs!.unpriced.length)}</b> · {plural(plan.picks.length, 'concert')}
                <span className="text-gray-600 dark:text-gray-400 max-sm:block"><span className="max-sm:hidden"> · </span>{daysText(plan)}</span>
              </p>
              <button
                type="button" onClick={() => save(plan)} disabled={saving === 'yes' || plan.picks.length === 0}
                className="min-h-[44px] flex-none rounded-lg bg-blue-700 px-6 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {saving === 'yes' ? <Busy>Saving…</Busy> : 'Save trip'}
              </button>
            </div>
          </div>
        )}
      </Bottom>
    </div>
  );
}
