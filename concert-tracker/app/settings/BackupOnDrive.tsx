'use client';

/** Settings: a copy of my backup on my Google Drive, once a day (#326), docs/BACKUP.md. */

import { useEffect, useState } from 'react';
import Link from 'next/link';
import Waiting, { Busy } from '@/app/components/Waiting';
import { ProviderLogo } from '@/app/components/ProviderButtons';
import type { DriveState } from '@/lib/driveBackup/account';

const CONNECT = '/api/google/connect?to=drive';
const button = 'inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-sm font-semibold disabled:opacity-60';
const primary = `${button} bg-blue-700 text-white hover:bg-blue-800`;
const plain = `${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`;
const danger = `${button} text-red-700 hover:bg-red-50 dark:text-red-300 dark:hover:bg-gray-700`;
const quiet = 'text-gray-600 dark:text-gray-400';
const green = 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200';
const amber = 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200';
const red = 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200';

/** What the way back from Google says (lib/oauth/flow.ts). */
const ENDED: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Your backup is on your Google Drive now.' },
  denied: { ok: false, text: "You didn't allow it on Google's page, so nothing was changed." },
  unticked: { ok: false, text: 'Google asked whether the app may put files on your Drive, and that box was left empty. Try again and tick it.' },
  other: { ok: false, text: 'You sign in here with another Google account. Pick that one, or disconnect it first (Settings, Account).' },
  taken: { ok: false, text: 'This Google account signs in as somebody else here. Disconnect it there first.' },
  refused: { ok: false, text: "Google refused: this server's app ID or secret is wrong." },
  failed: { ok: false, text: "Switching it on didn't work. Try again." },
};
const TROUBLE: Record<'retry' | 'refused' | 'ended', { color: string; text: string }> = {
  retry: { color: amber, text: "The last copy didn't work. The app tries again by itself." },
  refused: { color: amber, text: 'No copy gets onto your Google Drive at the moment. The app tries again by itself.' },
  ended: { color: red, text: 'The permission is over: you took it back, or it ran out. No copies are made until you allow it again.' },
};
const OFF = { ok: true, text: 'It is switched off. The copies stay on your Google Drive.' };
export const moment = (at: number) => new Date(at * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** While a copy is on its way there. */
const ASK_AGAIN_MS = 2000;

export default function BackupOnDrive({ isAdmin, ended, state, setState }: { isAdmin: boolean; ended: string | null; state: DriveState | null; setState: (state: DriveState) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [end, setEnd] = useState(ended && Object.hasOwn(ENDED, ended) ? ENDED[ended] : null);

  /** What went wrong; null: nothing. */
  const send = (method: 'GET' | 'POST' | 'DELETE'): Promise<string | null> =>
    fetch('/api/settings/backup/drive', { method })
      .then(async (r) => {
        const answer = await r.json();
        if (!r.ok) return answer.error;
        setState(answer);
        return null;
      })
      .catch(() => "The server didn't answer. Try again.");
  useEffect(() => {
    void send('GET').then(setError);
    // Said once: a reload, another tab and back, or a bookmark must not say it again.
    if (ended) window.history.replaceState(null, '', '/settings?tab=backup');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const working = state?.drive?.busy ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => void send('GET'), ASK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [working]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (method: 'POST' | 'DELETE') => {
    setBusy(true);
    setEnd(null);
    const problem = await send(method);
    setError(problem);
    if (method === 'DELETE' && problem === null) setEnd(OFF);
    setBusy(false);
  };

  const drive = state?.drive;
  // Allowed is not yet done: it is said once the copy is there.
  const there = drive && !drive.trouble && !drive.busy && drive.checkedAt !== null;
  const said = end && (end !== ENDED.connected || there) && <p role={end.ok ? 'status' : 'alert'} className={`mt-4 rounded-md border p-4 text-sm ${end.ok ? green : red}`}>{end.text}</p>;
  const over = drive?.trouble === 'ended';
  const trouble = drive?.trouble && !working ? TROUBLE[drive.trouble] : null;
  return (
    <section aria-labelledby="drive-title" className="mt-6 border-t border-gray-200 pt-6 dark:border-gray-700">
      <h2 id="drive-title" className="text-xl font-semibold">A copy on your Google Drive</h2>
      <p className={`mt-1 text-sm ${quiet}`}>
        Once a day, when something of yours has changed, the app puts such a file on your Google Drive. The last copy of each of ten days stays there, and the last one of each of twelve months.
      </p>
      {said}
      {drive && (
        <>
          {!over && (
            <div className="mt-4 flex items-center gap-3 text-sm">
              <ProviderLogo id="google" />
              <p className="min-w-0">
                <span className="block break-words font-semibold">On{state.account && `: ${state.account}`}</span>
                <span className={`block ${quiet}`} aria-live="polite">{working ? <Waiting isSaid={false}>Copying…</Waiting> : whatIsThere(drive)}</span>
              </p>
            </div>
          )}
          {drive.found && <p role="status" className={`mt-3 rounded-md border p-4 text-sm ${green}`}>There are copies on your Google Drive from before. If you want something back from them, choose one below.</p>}
          {trouble ? (
            <div role="alert" className={`mt-3 rounded-md border p-4 text-sm ${trouble.color}`}>
              {trouble.text}
              {drive.problem && !over && <span className="mt-1 block break-words text-xs">{drive.problem}</span>}
            </div>
          ) : drive.late && !working && (
            <p role="alert" className={`mt-3 rounded-md border p-4 text-sm ${amber}`}>For more than two days nothing was copied or looked at. Copy it now, and tell whoever looks after this server.</p>
          )}
        </>
      )}
      {state && !state.available ? (
        <p className={`mt-4 text-sm ${quiet}`}>
          Google isn&apos;t set up on this server.{' '}
          {isAdmin && <Link href="/admin/settings" className="font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">Enter the app&apos;s ID and secret</Link>}
        </p>
      ) : state && !drive && (
        <p className="mt-4 text-sm">
          Google asks whether the app may put files there. It sees only those it has made, none of your others. They can be read there like any file of yours, also your private notes, your passport&apos;s country and your visas.
          {!state.account && ' You can also sign in here with this Google account then.'}
        </p>
      )}
      {state && (
        <div className="mt-4 flex flex-wrap gap-3">
          {/* Not a Link: it leaves the site, and looking ahead at it would start connecting. */}
          {state.available && (!drive || over) && <a href={CONNECT} className={over ? primary : plain}>{over ? 'Allow it again' : 'Switch it on'}</a>}
          {state.available && drive && !over && <button type="button" onClick={() => act('POST')} disabled={busy || working} className={plain}>{busy || working ? <Busy>Copying…</Busy> : 'Copy now'}</button>}
          {drive && <button type="button" onClick={() => act('DELETE')} disabled={busy} className={danger}>Switch it off</button>}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>}
      {drive && <p className={`mt-3 text-xs ${quiet}`}>Switched off, the copies stay there. The app keeps Google&apos;s permission until you disconnect Google (Settings, Account).</p>}
    </section>
  );
}

function whatIsThere({ copiedAt, checkedAt, nextAt, trouble }: NonNullable<DriveState['drive']>): string {
  if (copiedAt === null) return trouble ? 'No copy yet.' : `No copy yet. The first one is made after ${moment(nextAt)}.`;
  const last = `Last copy: ${moment(copiedAt)}.`;
  if (checkedAt === null) return trouble ? last : `${last} The next one is made after ${moment(nextAt)}.`;
  return checkedAt - copiedAt > 60 ? `${last} Looked at ${moment(checkedAt)}: nothing new since.` : last;
}
