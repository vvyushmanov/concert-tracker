'use client';

/**
 * Where the user's artists on Spotify come from, one source at a time, and one list to pick from
 * (#179). Each source is read page by page: what one has given stays when it, or another, fails.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, Plus, RotateCcw } from 'lucide-react';
import Waiting, { Busy, Spinner } from '@/app/components/Waiting';
import { normalizeText } from '@/lib/concertList';
import type { Playlist } from '@/lib/spotify/api';
import { useBeforeNext } from '@/app/welcome/beforeNext';

const SOURCES: { id: string; label: string; unit?: [string, string]; ours?: boolean }[] = [
  { id: 'followed', label: 'Artists I follow' },
  { id: 'top-month', label: 'Top artists, 4 weeks' },
  { id: 'top-half', label: 'Top artists, 6 months' },
  { id: 'top-year', label: 'Top artists, a year' },
  { id: 'liked', label: 'Liked songs', unit: ['liked song', 'liked songs'] },
  { id: 'albums', label: 'Saved albums', unit: ['saved album', 'saved albums'] },
  { id: 'plays', label: 'Whom I listened to', unit: ['play', 'plays'], ours: true },
];
const STEP = 100;
const button = 'inline-flex min-h-[44px] items-center gap-2 rounded-md px-4 text-sm font-semibold';
const field = 'min-h-[44px] rounded-md border border-gray-300 bg-white px-3 text-sm dark:border-gray-600 dark:bg-gray-700';

interface Item {
  id: string;
  name: string;
  image: string | null;
  count: number;
  standing: 'new' | 'following' | 'namesake';
  concerts: number;
}
interface Row extends Omit<Item, 'count'> {
  key: string;
  /** source → how many songs, albums or plays */
  from: Map<string, number>;
}
interface Progress {
  state: 'loading' | 'done' | 'failed';
  read: number;
  total: number | null;
  next: string | null;
  problem?: string;
}

class Failed extends Error {}
async function ask(source: string, cursor: string | null) {
  const query = new URLSearchParams({ source, ...(cursor !== null && { cursor }) });
  const r = await fetch(`/api/spotify/artists?${query}`).catch(() => null);
  const body = await r?.json().catch(() => null);
  if (r?.ok && body) return body;
  if (body?.error === 'refused') throw new Failed(`Spotify doesn't allow this one: ${body.detail}.`);
  if (body?.error === 'ended') throw new Failed('The connection to Spotify is over. Connect again in the settings.');
  if (body?.error === 'retry') throw new Failed(`Spotify didn't answer (${body.detail}). Try again${body.afterSeconds > 90 ? ` in ${Math.ceil(body.afterSeconds / 60)} minutes` : ' in a moment'}.`);
  throw new Failed("That didn't work. Try again.");
}

/** How connecting ended, on the way back to the setup (lib/oauth/flow.ts). */
const ENDED: Record<string, string> = {
  taken: 'This Spotify account signs in as somebody else here.',
  denied: "You didn't allow it on Spotify's page, so nothing was connected.",
  refused: "Spotify refused it. It works only for the people on this server's list there.",
  failed: "Connecting didn't work. Try again.",
};
/** What the setup looks through by itself. */
const FIRST = ['followed', 'top-half'];

export default function SpotifyArtists({ available, connected, lacks, hasPlays, setup = false, ended = null }: {
  available: boolean;
  connected: boolean;
  lacks: boolean;
  hasPlays: boolean;
  /** Part of the setup of the first sign-in (#198), not a page of its own. */
  setup?: boolean;
  ended?: string | null;
}) {
  const router = useRouter();
  const [rows, setRows] = useState<Map<string, Row>>(new Map());
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null);
  const [listsFailed, setListsFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [text, setText] = useState('');
  const [atLeast, setAtLeast] = useState(1);
  const [onlyWithConcerts, setOnlyWithConcerts] = useState(false);
  const [shown, setShown] = useState(STEP);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const add = (source: string, items: Item[]) => setRows((old) => {
    const now = new Map(old);
    const byId = new Map<string, string>();
    const byName = new Map<string, string[]>();
    const index = ({ key, id, name }: Row) => {
      if (id) byId.set(id, key);
      byName.set(normalizeText(name), [...new Set([...(byName.get(normalizeText(name)) ?? []), key])]);
    };
    now.forEach(index);
    for (const { count, ...item } of items) {
      // Two artists can have one name, so the ID says who it is. The history file knows names only: its
      // plays belong to the one of that name who can be followed, if there is just one.
      const named = (byName.get(normalizeText(item.name)) ?? []).map((key) => now.get(key)!).filter((row) => row.standing !== 'namesake');
      const nameOnly = named.find((row) => !row.id);
      const known = item.id ? now.get(byId.get(item.id) ?? '') ?? (item.standing === 'namesake' ? undefined : nameOnly) : named.length === 1 ? named[0] : nameOnly;
      const from = new Map(known?.from);
      from.set(source, (from.get(source) ?? 0) + count);
      const is = known?.id ? { ...known, image: known.image ?? item.image } : item;
      const row = { ...is, key: known?.key ?? (item.id || item.name), from };
      now.set(row.key, row);
      index(row);
    }
    return now;
  });

  const load = async (source: string) => {
    let { next = null, read = 0 } = progress[source] ?? {};
    const say = (p: Partial<Progress>) => setProgress((old) => ({ ...old, [source]: { ...{ state: 'loading', read, total: null, next }, ...old[source], ...p } as Progress }));
    say({ state: 'loading', problem: undefined });
    try {
      do {
        const page = await ask(source, next);
        if (!alive.current) return;
        add(source, page.items);
        // Songs without an artist we can read count as read too
        read = page.next === null ? page.total ?? read + page.items.length : source === 'followed' ? read + page.items.length : Number(page.next);
        next = page.next;
        say({ read, total: page.total, next });
      } while (next !== null);
      say({ state: 'done' });
    } catch (e) {
      if (alive.current) say({ state: 'failed', next, problem: e instanceof Failed ? e.message : "That didn't work. Try again." });
    }
  };

  const loadPlaylists = async () => {
    setListsFailed(null);
    try {
      const all: Playlist[] = [];
      for (let next: string | null = '0'; next !== null; ) {
        const page: { items: Playlist[]; next: string | null } = await ask('playlists', next);
        all.push(...page.items);
        next = page.next;
      }
      if (alive.current) setPlaylists(all);
    } catch (e) {
      if (alive.current) setListsFailed(e instanceof Failed ? e.message : "That didn't work. Try again.");
    }
  };

  const nameOf = (source: string) => SOURCES.find((s) => s.id === source)?.label ?? playlists?.find((p) => source === `playlist-${p.id}`)?.name ?? 'Playlist';
  const wherefrom = (row: Row) => [...row.from].map(([source, count]) => {
    const unit = SOURCES.find((s) => s.id === source)?.unit ?? (source.startsWith('playlist-') ? ['song', 'songs'] : null);
    if (!unit) return source === 'followed' ? 'followed there' : nameOf(source).toLowerCase();
    return `${count.toLocaleString('en-US')} ${unit[count === 1 ? 0 : 1]}${source.startsWith('playlist-') ? ` in ${nameOf(source)}` : ''}`;
  }).join(' · ');
  /** By its number where the source has one; whom they follow or hear most is wanted in any case. */
  const weight = (row: Row) => Math.max(...[...row.from].map(([source, count]) => (source === 'followed' || source.startsWith('top-') ? Infinity : count)));

  const all = useMemo(() => [...rows.values()], [rows]);
  const fresh = all.filter((row) => row.standing === 'new');
  const query = normalizeText(text.trim());
  const list = fresh
    .filter((row) => weight(row) >= atLeast && (!onlyWithConcerts || row.concerts > 0) && normalizeText(row.name).includes(query))
    .sort((a, b) => b.from.size - a.from.size || Math.max(...b.from.values()) - Math.max(...a.from.values()) || a.name.localeCompare(b.name));
  const chosen = fresh.filter((row) => picked.has(row.key));
  const already = all.filter((row) => row.standing === 'following').length;
  const namesakes = all.filter((row) => row.standing === 'namesake').map((row) => row.name);
  const everyShown = list.length > 0 && list.every((row) => picked.has(row.key));
  const loading = Object.values(progress).some((p) => p.state === 'loading');

  const pick = (keys: string[], on: boolean) => setPicked((old) => {
    const now = new Set(old);
    for (const key of keys) on ? now.add(key) : now.delete(key);
    return now;
  });

  const follow = async () => {
    setBusy(true);
    setMessage(null);
    let followed = 0;
    let failed = false;
    for (let i = 0; i < chosen.length && !failed; i += 200) {
      const part = chosen.slice(i, i + 200);
      const r = await fetch('/api/spotify/artists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artists: part.map(({ id, name }) => ({ id, name })) }) }).catch(() => null);
      const body = r?.ok ? await r.json().catch(() => null) : null;
      if (!body) { failed = true; break; }
      followed += body.followed;
      setRows((old) => {
        const now = new Map(old);
        for (const row of part) now.set(row.key, { ...now.get(row.key)!, standing: 'following' });
        // Whoever else has that name can't be followed any more: names are unique here
        const taken = new Set(part.map((row) => normalizeText(row.name)));
        for (const row of now.values()) if (row.standing === 'new' && taken.has(normalizeText(row.name))) now.set(row.key, { ...row, standing: 'namesake' });
        return now;
      });
      pick(part.map((row) => row.key), false);
    }
    setBusy(false);
    const said = `You follow ${followed.toLocaleString('en-US')} more ${followed === 1 ? 'artist' : 'artists'} now.`;
    setMessage(failed ? { ok: false, text: `${followed > 0 ? `${said} ` : ''}The others didn't work. Try again.` } : { ok: true, text: `${said} New ones get their pictures in the next minutes.` });
    router.refresh();
    return !failed;
  };
  useBeforeNext(setup && chosen.length > 0 ? follow : null);

  const began = useRef(false);
  useEffect(() => {
    if (!setup || !connected || lacks || began.current) return;
    began.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the same as a press of the source's button: it shows as loading, then asks
    for (const source of FIRST) void load(source);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, with what the page began with
  }, []);

  const card = `${setup ? 'mt-6 first:mt-0' : 'mt-6'} rounded-lg bg-white p-6 shadow-md dark:bg-gray-800`;
  const usable = SOURCES.filter((s) => (s.ours ? hasPlays : connected));
  return (
    <div>
      {!setup && <p className="mt-2 text-gray-600 dark:text-gray-400">Pick whom you want to follow here. Nobody is followed before you say so.</p>}
      {(!connected || lacks) && (
        <div className={card}>
          {setup && <h2 className="mb-1 text-lg font-semibold">From your Spotify</h2>}
          {setup && ended && ENDED[ended] && <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-400">{ENDED[ended]}</p>}
          <p className="text-sm">
            {setup && !connected ? "Pick from whom you follow and listen to there, and get suggestions later. Nobody is followed before you say so, and nothing changes on your Spotify." : !connected ? (available ? 'Your Spotify is not connected.' : "Spotify isn't set up on this server.") : 'You connected Spotify before this page existed: it needs your permission to read whom you follow, like and listen to.'}
          </p>
          {/* Not a Link: it leaves the site */}
          {available && <a href={`/api/spotify/connect${setup ? '?to=setup' : ''}`} className={`${button} mt-3 bg-blue-700 text-white hover:bg-blue-800`}>{connected ? 'Connect again' : 'Connect Spotify'}</a>}
        </div>
      )}

      {usable.length > 0 && (
        <section aria-labelledby="sources" className={card}>
          <h2 id="sources" className="text-lg font-semibold">{setup ? 'From your Spotify' : 'Where to look'}</h2>
          {setup && <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">Pick from the list below. Nobody is followed before you say so.</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {[...usable, ...(playlists ?? []).filter((p) => progress[`playlist-${p.id}`]).map((p) => ({ id: `playlist-${p.id}`, label: p.name }))].map(({ id, label }) => {
              const p = progress[id];
              const Icon = !p ? Plus : p.state === 'loading' ? Spinner : p.state === 'done' ? Check : RotateCcw;
              return (
                <button key={id} type="button" disabled={p?.state === 'loading' || p?.state === 'done'} onClick={() => load(id)}
                  className={`${button} border ${p?.state === 'done' ? 'border-green-700 bg-green-50 text-green-900 dark:bg-green-900/30 dark:text-green-200' : 'border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600'}`}>
                  <Icon aria-hidden="true" className="h-4 w-4 flex-none" />
                  <span className="break-words text-left">{label}{p?.state === 'loading' && p.total ? ` · ${p.read.toLocaleString('en-US')} of ${p.total.toLocaleString('en-US')}` : ''}</span>
                </button>
              );
            })}
            {connected && (playlists === null ? (
              <button type="button" onClick={loadPlaylists} className={`${button} border border-gray-300 bg-white hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-700 dark:hover:bg-gray-600`}>
                <Plus aria-hidden="true" className="h-4 w-4 flex-none" />A playlist…
              </button>
            ) : (
              <select aria-label="A playlist" value="" onChange={(e) => e.target.value && load(`playlist-${e.target.value}`)} className={`${field} max-w-full`}>
                <option value="">{playlists.length > 0 ? 'A playlist…' : 'You have no playlists'}</option>
                {playlists.filter((p) => !progress[`playlist-${p.id}`]).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.songs})</option>)}
              </select>
            ))}
          </div>
          {[...Object.entries(progress).filter(([, p]) => p.state === 'failed').map(([id, p]) => [nameOf(id), p.problem] as const), ...(listsFailed ? [['Playlists', listsFailed] as const] : [])].map(([name, problem]) => (
            <p key={name} role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{name}: {problem}</p>
          ))}
        </section>
      )}

      {message && <p role={message.ok ? 'status' : 'alert'} className={`mt-6 rounded-md border p-4 text-sm ${message.ok ? 'border-green-200 bg-green-50 text-green-800' : 'border-red-200 bg-red-50 text-red-800'}`}>{message.text}{message.ok && !setup && <> <Link href="/" className="font-medium underline underline-offset-2">See your concerts</Link></>}</p>}

      {all.length > 0 && (
        <section aria-labelledby="found" className={card}>
          <h2 id="found" className="text-lg font-semibold">{fresh.length.toLocaleString('en-US')} {fresh.length === 1 ? 'artist' : 'artists'} you don&apos;t follow yet</h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {already > 0 && `${already.toLocaleString('en-US')} more you follow already. `}
            {namesakes.length > 0 && `Can't be followed here, because another artist has the same name: ${namesakes.slice(0, 5).join(', ')}${namesakes.length > 5 ? ` and ${namesakes.length - 5} more` : ''}.`}
          </p>
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <label className="min-w-0 flex-1 basis-48 text-sm font-medium">Search
              <input type="search" value={text} onChange={(e) => { setText(e.target.value); setShown(STEP); }} className={`${field} mt-1 block w-full font-normal`} />
            </label>
            <label className="text-sm font-medium">At least this many songs or plays
              <input type="number" min={1} value={atLeast} onChange={(e) => setAtLeast(Math.max(1, Number(e.target.value) || 1))} className={`${field} mt-1 block w-28 font-normal`} />
            </label>
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={onlyWithConcerts} onChange={(e) => setOnlyWithConcerts(e.target.checked)} className="h-5 w-5 accent-blue-600" />
              Only with concerts in my countries
            </label>
          </div>
          {list.length === 0 ? <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">{loading ? <Waiting>Still looking…</Waiting> : 'Nobody fits.'}</p> : (
            <>
              <label className="mt-4 flex min-h-[44px] cursor-pointer items-center gap-3 border-b border-gray-200 text-sm font-semibold dark:border-gray-700">
                <input type="checkbox" checked={everyShown} onChange={(e) => pick(list.map((row) => row.key), e.target.checked)} className="h-5 w-5 flex-none accent-blue-600" />
                All {list.length.toLocaleString('en-US')} in this list
              </label>
              <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                {list.slice(0, shown).map((row) => (
                  <li key={row.key}>
                    <label className="flex min-h-[56px] cursor-pointer items-center gap-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-700/50">
                      <input type="checkbox" checked={picked.has(row.key)} onChange={(e) => pick([row.key], e.target.checked)} className="h-5 w-5 flex-none accent-blue-600" />
                      {row.image ? <Image src={row.image} alt="" width={40} height={40} className="h-10 w-10 flex-none rounded-full object-cover" /> : <span aria-hidden="true" className="h-10 w-10 flex-none rounded-full bg-gray-200 dark:bg-gray-700" />}
                      <span className="min-w-0">
                        <span className="block break-words font-medium">{row.name}</span>
                        <span className="block text-sm text-gray-600 dark:text-gray-400">{wherefrom(row)}{row.concerts > 0 && <b className="font-semibold text-green-800 dark:text-green-300"> · {row.concerts} {row.concerts === 1 ? 'concert' : 'concerts'} coming up</b>}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {list.length > shown && <button type="button" onClick={() => setShown(shown + STEP)} className={`${button} mt-3 border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700`}>Show {Math.min(STEP, list.length - shown)} more</button>}
            </>
          )}
          <div className="sticky bottom-[var(--bar-bottom)] -mx-6 -mb-6 mt-4 rounded-b-lg border-t border-gray-200 bg-white px-6 py-3 dark:border-gray-700 dark:bg-gray-800">
            <button type="button" onClick={follow} disabled={busy || chosen.length === 0} className={`${button} bg-blue-700 text-white hover:bg-blue-800 disabled:bg-gray-600`}>
              {busy ? <Busy>Following…</Busy> : chosen.length === 0 ? 'Pick artists to follow' : `Follow ${chosen.length.toLocaleString('en-US')} ${chosen.length === 1 ? 'artist' : 'artists'}`}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
