'use client';

/** Settings, Notifications: the same message in Telegram (#9). Connecting takes a tap here and one on "Start" there. */

import { useCallback, useEffect, useState } from 'react';
import { Shapes } from '@/app/components/Waiting';
import type { TelegramState } from '@/lib/telegramChat';

/** While the user is over in Telegram. */
const ASK_MS = 3000;
const button = 'inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-semibold';

export default function TelegramSwitch({ on, onSwitch, onConnection }: {
  on: boolean;
  onSwitch: (on: boolean) => Promise<void>;
  /** A chat was connected or forgotten: the server has changed the conditions. */
  onConnection: () => Promise<void>;
}) {
  const [state, setState] = useState<TelegramState | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = useCallback(async (method: 'GET' | 'DELETE' = 'GET'): Promise<TelegramState> => {
    const r = await fetch('/api/settings/telegram', { method });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }, []);

  useEffect(() => {
    ask().then(
      (now) => {
        setState(now);
        // This very question may have found their Start, pressed while the page was away.
        if (now.connected) void onConnection();
      },
      () => setError("Couldn't ask for the state of Telegram. Reload the page.")
    );
  }, [ask, onConnection]);

  // Waiting for "Start", also after the page was opened anew: only the link is lost then.
  // One question after the other, however long an answer takes.
  const waiting = link !== null || !!state?.waiting;
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      const now = await ask().catch(() => null); // a bad connection: ask again
      if (stopped) return;
      if (now && !now.waiting) {
        setLink(null);
        setState(now);
        if (now.connected) await onConnection();
        else setError('That link is too old now. Get a new one.');
        return;
      }
      timer = setTimeout(next, ASK_MS);
    };
    timer = setTimeout(next, ASK_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, ask, onConnection]);

  const act = async (what: () => Promise<void>, failed: string) => {
    setBusy(true);
    setError(null);
    await what().catch(() => setError(failed));
    setBusy(false);
  };
  const connect = () => act(async () => {
    const r = await fetch('/api/settings/telegram', { method: 'POST' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    setLink((await r.json()).url);
  }, "Telegram doesn't answer. Try again later.");
  const forget = () => act(async () => {
    setState(await ask('DELETE'));
    await onConnection();
  }, "Couldn't disconnect. Try again.");

  const turn = (to: boolean) => act(async () => {
    await onSwitch(to);
    await ask().then(setState, () => {}); // disconnected on another page: then it didn't turn on
  }, '');

  if (!state) return error ? <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p> : <div className="mt-3"><Shapes>Asking how it is with Telegram…</Shapes></div>;
  return (
    <div className="mt-1">
      {state.connected ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <label className="-mx-2 flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md px-2 py-2.5 hover:bg-gray-50 dark:hover:bg-gray-700/50">
            <input type="checkbox" checked={on} onChange={(e) => turn(e.target.checked)} className="mt-0.5 h-5 w-5 flex-none accent-blue-600" />
            <span className="text-sm">
              <span className="block font-semibold">Tell me in Telegram</span>
              <span className="block text-gray-600 dark:text-gray-400">Connected: {state.connected}</span>
              {!state.available && (
                <span className="block text-gray-600 dark:text-gray-400">
                  This server can&apos;t send to Telegram now.{on && ' Until it can, the messages come under the bell.'}
                </span>
              )}
            </span>
          </label>
          <button type="button" onClick={forget} disabled={busy} className={`${button} text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-gray-700`}>Disconnect</button>
        </div>
      ) : !state.available ? (
        <p className="py-2 text-sm text-gray-600 dark:text-gray-400">Messages in Telegram aren&apos;t set up on this server.</p>
      ) : link ? (
        <div role="status" className="rounded-md border border-blue-200 bg-blue-50 p-4 text-sm dark:border-blue-800 dark:bg-blue-950">
          <p>Open the chat with the bot and press <b>Start</b> there. This page notices it by itself. The link works for 10 minutes.</p>
          <a href={link} target="_blank" rel="noopener noreferrer" className={`${button} mt-3 bg-blue-700 text-white hover:bg-blue-800`}>Open Telegram</a>
        </div>
      ) : state.waiting ? (
        <div role="status" className="rounded-md border border-blue-200 bg-blue-50 p-4 text-sm dark:border-blue-800 dark:bg-blue-950">
          <p>Waiting for <b>Start</b> in the chat with the bot. This page notices it by itself.</p>
          <button type="button" onClick={connect} disabled={busy} className={`${button} mt-3 border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`}>Get a new link</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
          <p className="text-sm">
            <span className="block font-semibold">In Telegram</span>
            <span className="block text-gray-600 dark:text-gray-400">The same message, with the dates in it.</span>
          </p>
          <button type="button" onClick={connect} disabled={busy} className={`${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`}>Connect Telegram</button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
}
