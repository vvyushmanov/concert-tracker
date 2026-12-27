'use client';

/**
 * Settings, under the connection to Spotify: load the user's own history file (#180), docs/SPOTIFY.md.
 * It is read here in the browser. Only when, whom and which song goes to the server, part by part;
 * what has arrived when it breaks off is right, and the same file again completes it.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileUp } from 'lucide-react';
import type { SpotifyState } from '@/lib/spotify/account';

const PRIVACY = 'https://www.spotify.com/account/privacy/';
const privacy = <a href={PRIVACY} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline underline-offset-2 dark:text-blue-400">Spotify&apos;s privacy page</a>;
const day = (at: number) => new Date(at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export default function SpotifyHistory({ file, onLoaded }: { file: SpotifyState['file']; onLoaded: (state: SpotifyState) => void }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  /** What is going on, and how much of it is done (0 to 1). */
  const [work, setWork] = useState<{ text: string; done: number } | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);

  // The Artists page links here (#395). This is drawn only once the settings have loaded, too late for the browser to find it.
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash === '#history') section.current?.scrollIntoView();
  }, []);

  const load = async (chosen: File[]) => {
    setSaid(null);
    setWork({ text: 'Reading the file…', done: 0 });
    try {
      // Only who loads a file needs the code to unpack one
      const { parts, readHistory } = await import('@/lib/spotify/historyFile');
      const given = await Promise.all(chosen.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      const history = await readHistory(given, async (done, all) => {
        setWork({ text: 'Reading the file…', done: (done / all) * 0.4 });
        await new Promise((resolve) => setTimeout(resolve)); // the page shows it
      });
      const send = async (query: string, body?: object) => {
        for (let tried = 1; ; tried++) {
          const r = await fetch(`/api/spotify/history${query}`, { method: 'POST', ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }).catch(() => null);
          if (r?.ok) return r.json();
          if (tried === 3 || (r && r.status < 500)) throw new Error(`HTTP ${r?.status}`);
          await new Promise((resolve) => setTimeout(resolve, tried * 2000));
        }
      };
      const all = parts(history);
      let sent = 0;
      for (const [i, part] of all.entries()) {
        setWork({ text: `Storing: ${sent.toLocaleString('en-US')} of ${count(history.plays.length, 'play')}`, done: 0.4 + (i / all.length) * 0.5 });
        await send('', part);
        sent += part.plays.length;
      }
      setWork({ text: 'Counting…', done: 0.95 });
      onLoaded(await send('?end=1'));
      router.refresh(); // the page they came from has other numbers now, and Back would show the old ones
      const left = [history.short > 0 && `${count(history.short, 'song')} played for less than 30 seconds`, history.other > 0 && `${count(history.other, 'podcast, audiobook or other entry', 'podcasts, audiobooks and the like')}`].filter(Boolean).join(' and ');
      const { from } = history.ranges[0];
      setSaid({ ok: true, text: `${count(history.plays.length, 'play')} from ${day(from)} to ${day(history.ranges.at(-1)!.to)} loaded.${left && ` Not counted: ${left}.`}` });
    } catch (e) {
      setSaid({ ok: false, text: e instanceof Error && e.name === 'NotAHistory' ? e.message : 'It broke off. What was stored is right. Reload the page and choose the same file again to load the rest.' });
    }
    setWork(null);
    if (input.current) input.current.value = '';
  };

  return (
    <section ref={section} id="history" aria-labelledby="history-title" className="mt-6 scroll-mt-16 border-t border-gray-200 pt-6 dark:border-gray-700">
      <h3 id="history-title" className="font-semibold">Your whole history</h3>
      {file.length > 0 ? (
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          From your file, everything {file.map((r) => `from ${day(r.from)} to ${day(r.to)}`).join(' and ')} is counted. A newer file adds what is missing; none is counted twice.
          To get one, ask for &ldquo;Extended streaming history&rdquo; on {privacy} again. It arrives by email within 30 days.
        </p>
      ) : (
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          Spotify gives the app your last 50 plays only. Everything since you joined comes in a file:
          on {privacy} ask
          for &ldquo;Extended streaming history&rdquo;. It arrives by email within 30 days.
        </p>
      )}
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Choose the zip as it is. It stays in your browser: only when you played what goes to the server, not where or on which device.</p>
      {said && <p role={said.ok ? 'status' : 'alert'} className={`mt-3 rounded-md border p-4 text-sm ${said.ok ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200' : 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200'}`}>{said.text}</p>}
      {work ? (
        <div className="mt-3 text-sm">
          <p id="history-work">{work.text}</p>
          <progress aria-labelledby="history-work" value={work.done} max={1} className="mt-1 h-2 w-full accent-blue-700" />
          <p className="mt-1 text-gray-600 dark:text-gray-400">Keep this page open.</p>
        </div>
      ) : (
        <>
          <input ref={input} type="file" multiple accept=".zip,.json,application/zip,application/json" aria-label="History file from Spotify" className="sr-only" tabIndex={-1}
            onChange={(e) => e.target.files?.length && void load([...e.target.files])} />
          <button type="button" onClick={() => input.current?.click()} className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-md border border-gray-300 bg-white px-4 text-sm font-semibold hover:bg-gray-50 dark:border-gray-500 dark:bg-gray-700 dark:hover:bg-gray-600">
            <FileUp aria-hidden="true" className="h-4 w-4 flex-none" />{file.length > 0 ? 'Load a newer file' : 'Choose the file'}
          </button>
        </>
      )}
    </section>
  );
}
