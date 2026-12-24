/** What the user wants to be told about a saved trip (#220). Each one is on the server at once. */
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { Tell, Tells } from '@/lib/trips/tell';

const NAME: Record<Tell, string> = {
  visa: 'It’s time to apply for a visa: two weeks and a week before the last day',
  gone: 'A concert of the trip is cancelled or moved',
  near: 'Another concert of yours appears that fits into the trip',
  price: 'The flights get 15% cheaper',
};

/** `withPrice`: somebody looks the flights up. `onChange`: false when it isn't saved. */
export default function TellMe({ tells, withPrice, onChange }: { tells: Tells; withPrice: boolean; onChange: (tell: Partial<Tells>) => Promise<boolean> }) {
  /** Changed here, and not yet on the page as it was loaded. */
  const [now, setNow] = useState(tells);
  const [loaded, setLoaded] = useState(tells);
  /** The last press of each that is on its way. */
  const [sending, setSending] = useState<Partial<Record<Tell, number>>>({});
  // Another device switched one. What was pressed here since counts more
  const switched = (Object.keys(NAME) as Tell[]).filter((key) => tells[key] !== loaded[key]);
  if (switched.length > 0) {
    setLoaded(tells);
    setNow((n) => ({ ...n, ...Object.fromEntries(switched.filter((key) => !sending[key]).map((key) => [key, tells[key]])) }));
  }
  const [failed, setFailed] = useState(false);
  /** As the server has them, as far as this page knows. */
  const server = useRef(tells);
  useEffect(() => {
    server.current = tells;
  }, [tells]);
  const presses = useRef<Partial<Record<Tell, number>>>({});
  /** One after another: the last press counts. */
  const queue = useRef(Promise.resolve());
  const change = (key: Tell, on: boolean) => {
    setNow((n) => ({ ...n, [key]: on }));
    setFailed(false);
    const press = (presses.current[key] ?? 0) + 1;
    presses.current[key] = press;
    setSending((n) => ({ ...n, [key]: press }));
    queue.current = queue.current.then(async () => {
      const done = await onChange({ [key]: on });
      if (done) server.current = { ...server.current, [key]: on };
      if (presses.current[key] !== press) return; // pressed again since: that one counts
      setSending((n) => ({ ...n, [key]: undefined }));
      if (done) return;
      const kept = server.current[key];
      setNow((n) => ({ ...n, [key]: kept }));
      setFailed(true);
    });
  };
  return (
    <section aria-labelledby="tell-title" className="rounded-xl bg-white p-4 dark:bg-gray-800">
      <h2 id="tell-title" className="text-lg font-semibold">Tell me when</h2>
      <div className="mt-1 grid">
        {(Object.keys(NAME) as Tell[]).filter((key) => key !== 'price' || withPrice).map((key) => (
          <label key={key} className="flex min-h-[44px] cursor-pointer items-center gap-3 py-1.5">
            <input type="checkbox" checked={now[key]} onChange={(e) => change(key, e.target.checked)} className="h-5 w-5 flex-none accent-blue-700" />
            <span>{NAME[key]}</span>
          </label>
        ))}
      </div>
      {failed && <p role="alert" className="mt-1 text-red-700 dark:text-red-400">That is not saved. Try again in a moment.</p>}
      <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
        Under the bell, and in Telegram if you <Link href="/settings?tab=notifications" className="text-blue-700 underline underline-offset-2 dark:text-blue-400">connected it</Link>.
        {!now.gone && ' When a concert you marked is cancelled, you still hear of it as usual.'}
      </p>
    </section>
  );
}
