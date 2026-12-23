'use client';

/** A saved trip (#217): the plan, still to be changed, with a name and notes. Every change is on the server at once. */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { daysNeeded, writeAddress, type Address } from '@/lib/trips/address';
import type { TripData } from '@/lib/trips/load';
import type { SavedTrip as Saved } from '@/lib/trips/saved';
import { daysText } from '@/lib/trips/view';
import Bottom from '../Bottom';
import PlanEditor from '../PlanEditor';
import { usePlan } from '../usePlan';
import { carryOver, takeSaid, useRefresh } from '../useRefresh';
import Name from './Name';
import Notes from './Notes';

/** `keepalive`: a change arrives also when the user closes the tab right after it. */
const send = (id: number, method: 'PATCH' | 'DELETE', body?: object) =>
  fetch(`/api/trips/${id}`, { method, keepalive: true, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });

export default function SavedTrip({ trip, saved }: { trip: TripData; saved: Saved }) {
  const { id } = saved;
  const router = useRouter();
  const { refresh, refreshing } = useRefresh();
  const [address, setAddress] = useState<Address>(saved.plan);
  const [showVersions, setShowVersions] = useState(false);
  const open = usePlan(trip, address, { saved: true, withVersions: showVersions });
  const [message, setMessage] = useState<{ text: string; before?: Address } | null>(null);
  const [failed, setFailed] = useState<'plan' | 'delete' | null>(null);
  const [saving, setSaving] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const said = takeSaid();
    if (said) setMessage(said);
  }, []);

  /** The version of the plan on the server, as far as this page knows, and what it is to be next. */
  const server = useRef(saved.version);
  const wanted = useRef<Address | null>(null);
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
      const sent: Address = wanted.current;
      const res = await send(id, 'PATCH', { plan: writeAddress(sent), version: server.current }).catch(() => null);
      if (res?.ok) {
        server.current = (await res.json()).version;
        if (wanted.current === sent) wanted.current = null;
      } else if (res?.status === 409 || res?.status === 404) {
        // The other device's plan comes with the refresh
        wanted.current = null;
        server.current = 0;
        setMessage({ text: 'The trip was changed on another device meanwhile. This is how it is now.' });
      } else {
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

  /** false: it isn't saved. */
  const describe = async (said: { name: string } | { notes: string }): Promise<boolean> => {
    const res = await send(id, 'PATCH', said).catch(() => null);
    if (res?.ok) refresh();
    return res?.ok ?? false;
  };
  const remove = async () => {
    setFailed(null);
    const res = await send(id, 'DELETE').catch(() => null);
    if (!res?.ok && res?.status !== 404) return setFailed('delete');
    carryOver({ text: `“${saved.name}” deleted`, deleted: id });
    router.replace('/trips');
  };

  const { concerts, rules, loaded } = trip;
  const need = daysNeeded(concerts.filter((c) => address.must.includes(c.id)), address.days, rules.today);
  const days = open.plan!; // a saved trip has days
  return (
    <>
      <Name ref={title} name={saved.name} onSave={(name) => describe({ name })} />
      <p className="mt-1 text-gray-600 dark:text-gray-400">{daysText(days, true)}</p>
      <PlanEditor
        trip={trip} open={open} onChange={change}
        loading={(saving || refreshing) && (need.out < loaded.out || need.back > loaded.back)}
        saved={{ showVersions, onShowVersions: setShowVersions }}
      >
        <Notes notes={saved.notes ?? ''} onSave={(notes) => describe({ notes })} />
        <button type="button" onClick={remove} className="min-h-[44px] justify-self-start rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-red-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-red-400 dark:hover:bg-gray-700">
          Delete trip
        </button>
      </PlanEditor>
      <Bottom
        message={
          failed === 'plan' ? { text: 'The last change is not saved.', button: 'Try again', onPress: () => save(address) }
          : failed === 'delete' ? { text: 'The trip is not deleted. Try again in a moment.', onClose: () => setFailed(null) }
          : message && { text: message.text, onClose: () => setMessage(null), ...(message.before && { button: 'Undo', onPress: goBack }) }
        }
      />
    </>
  );
}
