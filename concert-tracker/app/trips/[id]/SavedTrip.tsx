'use client';

/** A saved trip (#217): the plan, still to be changed, with a name and notes. Every change is on the server at once. */
import { useEffect, useRef, useState } from 'react';
import { daysNeeded, writeAddress } from '@/lib/trips/address';
import type { TripData } from '@/lib/trips/load';
import type { TripConcert } from '@/lib/trips/rules';
import type { Sharing } from '@/lib/trips/friends';
import { fareNow, isWatched, type Fare, type FareSources } from '@/lib/trips/fares';
import type { SavedTrip as Saved } from '@/lib/trips/saved';
import { daysText } from '@/lib/trips/view';
import Bottom from '../Bottom';
import { flightChosen } from '@/lib/trips/tickets';
import PlanEditor, { type Draft } from '../PlanEditor';
import { send } from '../send';
import { usePlan } from '../usePlan';
import { takeSaid, useRefresh } from '../useRefresh';
import FlightPrice from './FlightPrice';
import ForFriends, { Company } from './ForFriends';
import Name from './Name';
import Notes from './Notes';
import TellMe from './TellMe';
import { useSaved } from './useSaved';

interface SavedTripProps {
  trip: TripData;
  saved: Saved;
  /** Of its flights as they are saved. */
  fare: Fare | null;
  /** Where they are looked up. */
  sources: FareSources;
  sharing: Sharing;
}

export default function SavedTrip({ trip, saved, fare, sources, sharing }: SavedTripProps) {
  const { id } = saved;
  const { refresh, refreshing } = useRefresh();
  const { describe, remove } = useSaved(saved, refresh);
  const [draft, setDraft] = useState<Draft>({ plan: saved.plan, tickets: saved.tickets, stays: saved.stays });
  const { plan: address, tickets, stays } = draft;
  const [showVersions, setShowVersions] = useState(false);
  const open = usePlan(trip, address, { saved: true, withVersions: showVersions });
  const [message, setMessage] = useState<{ text: string; before?: Draft } | null>(null);
  const [failed, setFailed] = useState<'plan' | 'delete' | 'turn down' | null>(null);
  /** Of a currency: said until it is closed. */
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const said = takeSaid();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- taking the message empties it, and a status that is on the page from the start isn't read out
    if (said) setMessage(said);
  }, []);

  /** The version of the plan on the server, as far as this page knows, and what it is to be next. */
  const server = useRef(saved.version);
  const wanted = useRef<Draft | null>(null);
  /** Sent, and nobody knows whether it arrived. It goes first the next time: that tells the version. */
  const unanswered = useRef<Draft | null>(null);
  const running = useRef(false);
  // Changed on another device: the page was loaded again, and nothing of this one is on its way.
  useEffect(() => {
    if (saved.version <= server.current || wanted.current) return;
    server.current = saved.version;
    setDraft({ plan: saved.plan, tickets: saved.tickets, stays: saved.stays });
    setMessage((m) => (m?.before ? null : m));
  }, [saved]);

  /** One request at a time, always with the latest plan: quick changes can't overtake each other. */
  const save = async (next: Draft) => {
    wanted.current = next;
    if (running.current) return;
    running.current = true;
    setSaving(true);
    setFailed(null);
    let problem = false;
    while (wanted.current && !problem) {
      const sent: Draft = unanswered.current ?? wanted.current;
      const answer = await send(`/${id}`, 'PATCH', { plan: writeAddress(sent.plan), tickets: sent.tickets, stays: sent.stays, version: server.current });
      unanswered.current = null;
      if (answer?.ok) {
        server.current = answer.body.version;
        if (wanted.current === sent) wanted.current = null;
      } else if (answer?.status === 409 || answer?.status === 404) {
        // The other device's plan comes with the refresh
        wanted.current = null;
        server.current = 0;
        setMessage({ text: 'The trip was changed on another device meanwhile. This is how it is now.' });
      } else {
        unanswered.current = sent;
        problem = true;
      }
    }
    running.current = false;
    setSaving(false);
    if (problem) setFailed('plan');
    else refresh();
  };
  const change = (part: Partial<Draft>, text: string) => {
    const next = { ...draft, ...part };
    setMessage({ text, before: draft });
    setDraft(next);
    save(next);
  };
  const goBack = () => {
    const { before } = message!;
    setMessage(null);
    setDraft(before!);
    save(before!);
    title.current?.focus(); // the button is gone
  };

  /** Not on the page any more at once, and back when the server doesn't have it. */
  const [turnedDown, setTurnedDown] = useState<number[]>([]);
  const turnDown = async (c: TripConcert) => {
    // A plan that isn't saved is still to be sent, and the bar has the button for it
    const fail = (next: 'turn down' | null) => setFailed((f) => (f === 'plan' ? f : next));
    fail(null);
    setTurnedDown((list) => [...list, c.id]);
    setMessage({ text: `${c.who} is not for this trip. It stays among the other concerts of its day.` });
    title.current?.focus(); // the button is gone
    if (await describe({ turnDown: c.id })) return;
    setTurnedDown((list) => list.filter((id) => id !== c.id));
    setMessage(null);
    fail('turn down');
  };

  const removeIt = async () => {
    setFailed(null);
    if (!(await remove())) setFailed('delete');
  };

  const { concerts, rules, loaded } = trip;
  const need = daysNeeded(concerts.filter((c) => address.must.includes(c.id)), address, rules.today);
  const days = open.plan!; // a saved trip has days
  const watched = isWatched(days, sources, rules.today, tickets);
  return (
    <>
      <Name ref={title} name={saved.name} onSave={(name) => describe({ name })} />
      <p className="mt-1 text-gray-600 dark:text-gray-400">{daysText(days, true)}</p>
      <Company company={sharing.company} />
      <PlanEditor
        trip={trip} address={address} open={open} tickets={tickets}
        onChange={(plan, text) => change({ plan }, text)} onTickets={(next, text) => change({ tickets: next }, text)}
        stays={stays} onStays={(next, text) => change({ stays: next }, text)} onProblem={setProblem}
        loading={(saving || refreshing) && (need.out < loaded.out || need.back > loaded.back)}
        saved={{
          id: saved.id,
          showVersions, onShowVersions: setShowVersions, fare, onTurnDown: turnDown,
          fresh: saved.tells.near ? trip.fresh.filter((id) => !saved.turnedDown.includes(id) && !turnedDown.includes(id)) : [],
        }}
      >
        {(watched || (fareNow(days, fare, rules.today) !== null && !flightChosen(days, tickets))) && <FlightPrice plan={days} fare={fare} savedAt={saved.createdAt} today={rules.today} />}
        {days.back >= rules.today && <TellMe tells={saved.tells} withPrice={watched} onChange={(tell) => describe({ tell })} />}
        {days.back >= rules.today && <ForFriends sharing={sharing} onChange={(shown) => describe({ shown })} />}
        <Notes notes={saved.notes ?? ''} onSave={(notes) => describe({ notes })} />
        <button type="button" onClick={removeIt} className="min-h-[44px] justify-self-start rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-red-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-red-400 dark:hover:bg-gray-700">
          Delete trip
        </button>
      </PlanEditor>
      <Bottom
        message={
          failed === 'plan' ? { text: 'The last change is not saved.', button: 'Try again', onPress: () => save(draft) }
          : failed === 'delete' ? { text: 'The trip is not deleted. Try again in a moment.', onClose: () => setFailed(null) }
          : failed === 'turn down' ? { text: 'That is not saved. Try again in a moment.', onClose: () => setFailed(null) }
          : problem ? { text: problem, onClose: () => setProblem('') }
          : message && { text: message.text, onClose: () => setMessage(null), ...(message.before && { button: 'Undo', onPress: goBack }) }
        }
      />
    </>
  );
}
