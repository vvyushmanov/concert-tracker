import { useEffect, useRef, useState } from 'react';

type Switches = Record<string, boolean>;

/**
 * Switches that are on the server at once, one request after another: the last press of each counts.
 * `loaded`: as the page was loaded, the same object until it is loaded again. `onChange`: false when it isn't saved,
 * null when nobody knows. `failed`: what to say then.
 */
export function useSwitches<T extends Switches>(loaded: T, onChange: (changed: Partial<T>) => Promise<boolean | null>) {
  type Key = keyof T & string;
  /** Changed here, and not yet on the page as it was loaded. */
  const [now, setNow] = useState(loaded);
  const [known, setKnown] = useState(loaded);
  /** The last press of each that is on its way. */
  const [sending, setSending] = useState<Partial<Record<Key, number>>>({});
  const [failed, setFailed] = useState<{ key: Key; on: boolean; text: string } | null>(null);
  // Loaded again: another device may have switched one, or a change arrived after all. What is on its way counts more
  if (loaded !== known) {
    setKnown(loaded);
    const free = (Object.keys(loaded) as Key[]).filter((key) => !sending[key]);
    setNow((n) => ({ ...n, ...Object.fromEntries(free.map((key) => [key, loaded[key]])) }));
    // The server has what was pressed after all: nothing to say any more
    if (failed && free.includes(failed.key) && loaded[failed.key] === failed.on) setFailed(null);
  }
  /** As the server has them, as far as this page knows. */
  const server = useRef(loaded);
  useEffect(() => {
    server.current = loaded;
  }, [loaded]);
  const presses = useRef<Partial<Record<Key, number>>>({});
  const queue = useRef(Promise.resolve());
  const change = (key: Key, on: boolean) => {
    setNow((n) => ({ ...n, [key]: on }));
    setFailed(null);
    const press = (presses.current[key] ?? 0) + 1;
    presses.current[key] = press;
    setSending((n) => ({ ...n, [key]: press }));
    queue.current = queue.current.then(async () => {
      const done = await onChange({ [key]: on } as Partial<T>);
      if (done) server.current = { ...server.current, [key]: on };
      if (presses.current[key] !== press) return; // pressed again since: that one counts
      setSending((n) => ({ ...n, [key]: undefined }));
      if (done) return;
      const kept = server.current[key];
      setNow((n) => ({ ...n, [key]: kept }));
      setFailed({ key, on, text: done === null ? 'No answer came, so this may not be saved. Press it again.' : 'That is not saved. Try again in a moment.' });
    });
  };
  return { now, change, failed: failed?.text ?? null };
}
