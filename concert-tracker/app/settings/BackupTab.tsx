'use client';

/** Settings: a file with everything that is mine, and such a file back in (#326), docs/BACKUP.md. */

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Download, FileUp } from 'lucide-react';
import type { LeftOut, Outcome } from '@/lib/backup/import';
import { MAX_BYTES, MAX_PACKED, pack, TOO_LARGE } from '@/lib/backup/pack';

const button = 'inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-sm font-semibold disabled:opacity-60';
const plain = `${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600`;
const primary = `${button} bg-blue-700 text-white hover:bg-blue-800`;
const grey = 'text-sm text-gray-600 dark:text-gray-400';

const SETTINGS: Record<string, string> = {
  HOME_CITY: 'home city', NEAR_HOURS: 'how far is near', DEPARTURE_AIRPORTS: 'airports', NEWS_RULES: 'news', TRIP_LIMITS: 'how you travel', TRIP_VISAS: 'passport and visas', MAP_PRIVACY_GLOBAL: 'privacy',
};
const SHOWN = 100;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const day = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const both = ({ added, changed }: { added: number; changed: number }) => [added > 0 && `${added.toLocaleString('en-US')} added`, changed > 0 && `${changed.toLocaleString('en-US')} changed`].filter(Boolean).join(', ');

/** What an import adds and changes, line by line; none: nothing. */
function linesOf(o: Outcome): [what: string, how: string][] {
  const lines: [string, string][] = [
    ['Marks and notes', both(o.marks)],
    ['Artists you follow', both(o.artists)],
    ['Countries', both({ added: o.countries, changed: 0 })],
    ['Settings', o.settings.map((key) => SETTINGS[key] ?? key).join(', ')],
    ['Trips', both(o.trips)],
    ['Turned-down suggestions', both({ added: o.turnedDown + o.weeks, changed: 0 })],
    ['Plays from Spotify', both({ added: o.plays, changed: 0 })],
    ['Concerts new to this server', both({ added: o.concerts, changed: 0 })],
  ];
  return lines.filter(([, how]) => how);
}

export default function BackupTab({ isAdmin }: { isAdmin: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'making' | 'reading' | 'importing' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The chosen file and what it would do; `done`: what it did. */
  const [preview, setPreview] = useState<{ name: string; packed: Blob; outcome: Outcome; done: boolean } | null>(null);

  const download = async () => {
    setProblem(null);
    setBusy('making');
    try {
      const r = await fetch('/api/settings/backup');
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await r.blob());
      link.download = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? 'concert-tracker.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    } catch (e) {
      setProblem((e instanceof Error && !(e instanceof TypeError) && e.message) || "The server didn't answer. Try again.");
    }
    setBusy(null);
  };

  const send = async (name: string, packed: Blob, dry: boolean) => {
    const r = await fetch(`/api/settings/backup${dry ? '?dry=1' : ''}`, { method: 'POST', body: packed }).catch(() => null);
    const answer = await r?.json().catch(() => null);
    if (r?.ok && answer) setPreview({ name, packed, outcome: answer, done: !dry });
    else setProblem(answer?.error ?? (dry ? "The server didn't answer. Try again." : 'The connection broke, and the import may still be going on. Choose the same file again in a minute: you see what is still missing.'));
    return !!r?.ok;
  };
  const choose = async (file: File) => {
    setProblem(null);
    setPreview(null);
    setBusy('reading');
    const packed = file.size > MAX_BYTES ? null : await pack(file).catch(() => null);
    if (file.size > MAX_BYTES || (packed && packed.size > MAX_PACKED)) setProblem(TOO_LARGE);
    else if (packed) await send(file.name, packed, true);
    else setProblem("The file can't be read. Choose it again.");
    setBusy(null);
    if (input.current) input.current.value = ''; // so that the same one can be chosen again
  };
  const store = async () => {
    if (!preview) return;
    setProblem(null);
    setBusy('importing');
    const { name, packed } = preview;
    if (await send(name, packed, false)) router.refresh();
    else setPreview(null);
    setBusy(null);
  };

  return (
    <div className="rounded-lg bg-white p-6 text-gray-900 shadow-md dark:bg-gray-800 dark:text-gray-100">
      <h2 className="text-xl font-semibold">Download your backup</h2>
      <p className={`mt-1 ${grey}`}>
        One file with everything that is yours here: your marks and notes, the artists you follow with their play counts, your countries, settings and trips,
        the suggestions you turned down, and the plays collected from Spotify. Keep it, or take it to another server of this app.
      </p>
      <p className={`mt-2 ${grey}`}>
        Not in it: how you sign in, your connections to Spotify, Google Calendar and Telegram, your friends, and notifications. On another server you set these up anew.
      </p>
      <p className={`mt-2 ${grey}`}>Whoever has the file can read it, also your private notes, your passport&apos;s country and your visas.</p>
      <button type="button" onClick={download} disabled={busy !== null} className={`mt-4 ${plain}`}>
        <Download aria-hidden="true" className="h-4 w-4 flex-none" />{busy === 'making' ? 'Making the file…' : 'Download'}
      </button>

      <section aria-labelledby="import-title" className="mt-6 border-t border-gray-200 pt-6 dark:border-gray-700">
        <h2 id="import-title" className="text-xl font-semibold">Import a backup</h2>
        <p className={`mt-1 ${grey}`}>
          First you see what it would add and change. Of two versions of a mark the newer one wins, and nothing is deleted.{' '}
          {isAdmin ? 'Concerts this server doesn’t know are added, for everybody.' : 'Concerts this server doesn’t know are left out: only an admin’s import adds them.'}
        </p>
        {problem && <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">{problem}</p>}
        {preview && <Preview {...preview} />}
        {busy === 'importing' && <p role="status" className="mt-4 text-sm">Importing. A long history takes a minute: keep this page open.</p>}
        <input ref={input} type="file" accept=".json,application/json" aria-label="Backup file" className="sr-only" tabIndex={-1} onChange={(e) => e.target.files?.[0] && void choose(e.target.files[0])} />
        <div className="mt-4 flex flex-wrap gap-3">
          {preview && !preview.done && linesOf(preview.outcome).length > 0 ? (
            <>
              <button type="button" onClick={store} disabled={busy !== null} className={primary}>{busy === 'importing' ? 'Importing…' : 'Import'}</button>
              <button type="button" onClick={() => setPreview(null)} disabled={busy !== null} className={plain}>Cancel</button>
            </>
          ) : (
            <button type="button" onClick={() => input.current?.click()} disabled={busy !== null} className={plain}>
              <FileUp aria-hidden="true" className="h-4 w-4 flex-none" />{busy === 'reading' ? 'Reading the file…' : preview ? 'Choose another file' : 'Choose a file'}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function Preview({ name, outcome, done }: { name: string; outcome: Outcome; done: boolean }) {
  const lines = linesOf(outcome);
  const { marks, leftOut, toSpotify } = outcome;
  const notes = [
    marks.notes > 0 && `${count(marks.notes, 'note')} of yours ${done ? 'gave way' : marks.notes === 1 ? 'gives way' : 'give way'} to a newer one from the file.`,
    marks.hidden > 0 && `${count(marks.hidden, 'mark')} ${marks.hidden === 1 ? 'is' : 'are'} private here: the file hides all of them from your friends, and on this server you show yours.`,
    toSpotify && 'Whom you follow now is followed on Spotify too, with its next comparison: you have that switched on.',
  ].filter((note) => note !== false);
  return (
    <div className="mt-4">
      <div role="status" className={done ? 'rounded-md border border-green-200 bg-green-50 p-4 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200' : 'text-sm'}>
        {done ? 'Imported.' : lines.length > 0 ? <>What <span className="break-all font-semibold">{name}</span> would do:</> : 'All that can be imported from this file is here already.'}
      </div>
      {lines.length > 0 && (
        <dl className="mt-3 divide-y divide-gray-200 border-y border-gray-200 text-sm dark:divide-gray-700 dark:border-gray-700">
          {lines.map(([what, how]) => (
            <div key={what} className="flex flex-wrap justify-between gap-x-4 py-2">
              <dt>{what}</dt>
              <dd className="font-semibold">{how}</dd>
            </div>
          ))}
        </dl>
      )}
      {notes.map((note) => <p key={note} className="mt-3 text-sm">{note}</p>)}
      <NotImported {...leftOut} />
    </div>
  );
}

function NotImported({ concerts, trips, weeks, countries, unreadable }: Outcome['leftOut']) {
  const others = [
    trips.length > 0 && `${count(trips.length, 'trip')} with none of ${trips.length === 1 ? 'its' : 'their'} concerts here: ${trips.join(', ')}`,
    weeks > 0 && `${count(weeks, 'turned-down week')} with none of ${weeks === 1 ? 'its' : 'their'} concerts here`,
    countries.length > 0 && `${count(countries.length, 'country', 'countries')} nobody knows: ${countries.join(', ')}`,
    unreadable > 0 && `${count(unreadable, 'entry', 'entries')} of the file that can’t be read`,
  ].filter((text) => text !== false);
  if (concerts.length === 0 && others.length === 0) return null;
  const unknown = concerts.some((c) => c.why === null);
  const line = (c: LeftOut) => [c.name, c.city, day(c.day), c.why].filter(Boolean).join(' · ');
  return (
    <div className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      <h3 className="font-semibold">Left out</h3>
      {concerts.length > 0 && (
        <>
          <p className="mt-1">{count(concerts.length, 'concert')} with your marks or in your trips{unknown && ': this server doesn’t know them. Once it does, import the file again'}.</p>
          <ul aria-label="Concerts left out" tabIndex={0} className="mt-2 max-h-60 list-disc space-y-1 overflow-y-auto pl-5">
            {concerts.slice(0, SHOWN).map((c, i) => <li key={i}>{line(c)}</li>)}
            {concerts.length > SHOWN && <li>and {(concerts.length - SHOWN).toLocaleString('en-US')} more</li>}
          </ul>
        </>
      )}
      {others.map((text) => <p key={text} className="mt-2">{text}.</p>)}
    </div>
  );
}
