'use client';

/** A saved trip (#217): the plan, still to be changed, with a name and notes. Every change is on the server at once. */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { daysNeeded, writeAddress, type Address } from '@/lib/trips/address';
import type { TripData } from '@/lib/trips/load';
import type { TripConcert } from '@/lib/trips/rules';
import type { Tells } from '@/lib/trips/tell';
import type { Sharing } from '@/lib/trips/friends';
import { fareNow, isWatched, type Fare, type FareSources } from '@/lib/trips/fares';
import type { SavedTrip as Saved } from '@/lib/trips/saved';
import { daysText } from '@/lib/trips/view';
import Bottom from '../Bottom';
import PlanEditor from '../PlanEditor';
import { send } from '../send';
import { usePlan } from '../usePlan';
import { carryOver, takeSaid, useRefresh } from '../useRefresh';
import FlightPrice from './FlightPrice';
import ForFriends, { Company } from './ForFriends';
import Name from './Name';
import Notes from './Notes';
import TellMe from './TellMe';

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
  const router = useRouter();
  const { refresh, refreshing } = useRefresh();
  const [address, setAddress] = useState<Address>(saved.plan);
  const [showVersions, setShowVersions] = useState(false);
  const open = usePlan(trip, address, { saved: true, withVersions: showVersions });
  const [message, setMessage] = useState<{ text: string; before?: Address } | null>(null);
  const [failed, setFailed] = useState<'plan' | 'delete' | 'turn down' | null>(null);
  const [saving, setSaving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const said = takeSaid();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- taking the message empties it, and a status that is on the page from the start isn't read out
    if (said) setMessage(said);
  }, []);

  /** The version of the plan on the server, as far as this page knows, and what it is to be next. */
  const server = useRef(saved.version);
  const wanted = useRef<Address | null>(null);
  /** Sent, and nobody knows whether it arrived. It goes first the next time: that tells the version. */
  const unanswered = useRef<Address | null>(null);
  const running = useRef(false);
  // Changed on another device: the page was loaded again, and nothing of this one is on its way.
  useEffect(() => {
    if (saved.version <= server.current || wanted.current) return;
    server.current = saved.version;
    setAddress(saved.plan);
    setMessage((m) => (m?.before ? null : m));
  }, [saved]);

  /** One request at a time, always with the latest plan: quick changes can't overtake each other. */
  const save = async (next: Address) => {
    wanted.current = next;
    if (running.current) return;
    running.current = true;
    setSaving(true);
    setFailed(null);
    let problem = false;
    while (wanted.current && !problem) {
      const sent: Address = unanswered.current ?? wanted.current;
      const answer = await send(`/${id}`, 'PATCH', { plan: writeAddress(sent), version: server.current });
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
  const change = (next: Address, text: string) => {
    setMessage({ text, before: address });
    setAddress(next);
    save(next);
  };
  const goBack = () => {
    const { before } = message!;
    setMessage(null);
    setAddress(before!);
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

  /** false: it isn't saved. */
  const describe = async (said: { name: string } | { notes: string } | { tell: Partial<Tells> } | { turnDown: number } | { shown: boolean }): Promise<boolean> => {
    const answer = await send(`/${id}`, 'PATCH', said);
    if (answer?.ok) refresh();
    return answer?.ok ?? false;
  };
  const remove = async () => {
    setFailed(null);
    const answer = await send(`/${id}`, 'DELETE');
    if (!answer?.ok && answer?.status !== 404) return setFailed('delete');
    carryOver({ text: `“${saved.name}” deleted`, deleted: id });
    router.replace('/trips');
  };

  const { concerts, rules, loaded } = trip;
  const need = daysNeeded(concerts.filter((c) => address.must.includes(c.id)), address.days, rules.today);
  const days = open.plan!; // a saved trip has days
  const watched = isWatched(days, sources, rules.today);
  return (
    <>
      <Name ref={title} name={saved.name} onSave={(name) => describe({ name })} />
      <p className="mt-1 text-gray-600 dark:text-gray-400">{daysText(days, true)}</p>
      <Company company={sharing.company} />
      <PlanEditor
        trip={trip} address={address} open={open} onChange={change}
        loading={(saving || refreshing) && (need.out < loaded.out || need.back > loaded.back)}
        saved={{
          showVersions, onShowVersions: setShowVersions, fare, onTurnDown: turnDown,
          fresh: saved.tells.near ? trip.fresh.filter((id) => !saved.turnedDown.includes(id) && !turnedDown.includes(id)) : [],
        }}
      >
        {(watched || fareNow(days, fare, rules.today) !== null) && <FlightPrice plan={days} fare={fare} savedAt={saved.createdAt} today={rules.today} />}
        {days.back >= rules.today && <TellMe tells={saved.tells} withPrice={watched} onChange={(tell) => describe({ tell })} />}
        {days.back >= rules.today && <ForFriends sharing={sharing} kept={concerts.filter((c) => days.picks.includes(c) && sharing.keptPrivate.includes(c.id)).map((c) => c.who)} all={days.picks.length} onChange={(shown) => describe({ shown })} />}
        <Notes notes={saved.notes ?? ''} onSave={(notes) => describe({ notes })} />
        <button type="button" onClick={remove} className="min-h-[44px] justify-self-start rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-red-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-red-400 dark:hover:bg-gray-700">
          Delete trip
        </button>
      </PlanEditor>
      <Bottom
        message={
          failed === 'plan' ? { text: 'The last change is not saved.', button: 'Try again', onPress: () => save(address) }
          : failed === 'delete' ? { text: 'The trip is not deleted. Try again in a moment.', onClose: () => setFailed(null) }
          : failed === 'turn down' ? { text: 'That is not saved. Try again in a moment.', onClose: () => setFailed(null) }
          : message && { text: message.text, onClose: () => setMessage(null), ...(message.before && { button: 'Undo', onPress: goBack }) }
        }
      />
    </>
  );
}
