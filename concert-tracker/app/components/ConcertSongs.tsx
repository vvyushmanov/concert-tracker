'use client';

/** On a concert's page and in its panel: what will probably be played (#17), and a playlist of it in the user's Spotify (#182). */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import { ExternalLink, ListMusic, Loader2 } from 'lucide-react';
import { concertDay } from '@/lib/concertDates';
import type { ConcertSongs as Songs } from '@/lib/spotify/concertSongs';
import type { PlaylistState } from '@/lib/spotify/playlist';

const button = 'inline-flex min-h-[44px] items-center gap-2 rounded-lg px-4 text-sm font-medium';
const blue = `${button} bg-blue-700 text-white hover:bg-blue-800 disabled:bg-gray-600`;
const plain = `${button} border border-gray-300 hover:bg-gray-50 disabled:opacity-60 dark:border-gray-600 dark:hover:bg-gray-700`;
const link = 'text-blue-700 underline underline-offset-2 dark:text-blue-400';

const WHY: Record<string, string> = {
  ended: 'The connection to Spotify is over. Connect again in the settings.',
  reconnect: 'Spotify needs your permission to make playlists. Connect again in the settings.',
  nothing: 'Spotify has none of their songs.',
  nobody: 'Spotify has none of these performers.',
  past: 'The concert is over.',
};

/** setlist.fm may have to be asked first, one artist after the other. What is known is there before anybody misses it. */
const SAY_SO_MS = 400;

interface ConcertSongsProps {
  concertId: number;
  /** Not over yet: there are songs to look up. */
  upcoming: boolean;
  /** The heading's level where it is shown, and how sections look there. */
  heading: 'h2' | 'h3';
  headingClass: string;
  className?: string;
}

export default function ConcertSongs({ concertId, upcoming, heading: Heading, headingClass, className }: ConcertSongsProps) {
  const [songs, setSongs] = useState<Songs | null>(null);
  const [looking, setLooking] = useState(false);
  const [everybody, setEverybody] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const slow = setTimeout(() => setLooking(true), SAY_SO_MS);
    fetch(`/api/concerts/${concertId}/songs`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: Songs | null) => {
        if (!body || controller.signal.aborted) return;
        setSongs(body);
        setEverybody(body.playlist?.everybody ?? false);
      })
      .catch(() => {}) // the page is as good without it
      .finally(() => {
        clearTimeout(slow);
        if (!controller.signal.aborted) setLooking(false);
      });
    return () => {
      clearTimeout(slow);
      controller.abort();
    };
  }, [concertId]);

  if (!songs && looking && upcoming) {
    return (
      <section aria-labelledby="songs-title" className={className}>
        <Heading id="songs-title" className={headingClass}>Songs to expect</Heading>
        <p role="status" className="flex min-h-[44px] items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
          <Loader2 aria-hidden="true" className="h-4 w-4 flex-none animate-spin motion-reduce:animate-none" />Looking up what they have played lately…
        </p>
      </section>
    );
  }
  if (!songs || (songs.setlists.length === 0 && songs.can === 'no' && !songs.playlist)) return null;

  const make = async () => {
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/concerts/${concertId}/playlist`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ everybody }) }).catch(() => null);
    const body = await r?.json().catch(() => null);
    if (r?.ok && body) setSongs({ ...songs, playlist: body as PlaylistState });
    else setError(WHY[body?.error] ?? (body?.detail ? `Spotify didn't do it (${body.detail}). Try again in a moment.` : "That didn't work. Try again."));
    setBusy(false);
  };

  const { playlist, can, followed, all } = songs;
  const there = playlist && !playlist.gone;
  const Subheading = Heading === 'h2' ? 'h3' : 'h4';
  return (
    <section aria-labelledby="songs-title" className={className}>
      <Heading id="songs-title" className={headingClass}>{songs.setlists.length > 0 ? 'Songs to expect' : 'Songs for the way there'}</Heading>
      {songs.setlists.map((s) => (
        <details key={s.artistId} className="mt-2 rounded-lg border border-gray-200 dark:border-gray-700">
          <summary className="min-h-[44px] cursor-pointer px-4 py-2.5 text-sm">
            <b className="font-semibold">{s.name}</b>
            <span className="text-gray-600 dark:text-gray-400"> · {s.lastSongs} {s.lastSongs === 1 ? 'song' : 'songs'} on {format(concertDay(s.lastAt), 'd MMMM yyyy')}{s.lastPlace && ` in ${s.lastPlace}`}</span>
          </summary>
          <div className="px-4 pb-4 text-sm">
            <ol className="list-decimal space-y-1 pl-6">
              {s.songs.slice(0, s.lastSongs).map(([name, times]) => <li key={name}>{name} <Times times={times} shows={s.shows} /></li>)}
            </ol>
            {s.songs.length > s.lastSongs && (
              <>
                <Subheading className="mt-3 font-semibold">Not that night, but at other shows lately</Subheading>
                <ul className="mt-1 list-disc space-y-1 pl-6">
                  {s.songs.slice(s.lastSongs).map(([name, times]) => <li key={name}>{name} <Times times={times} shows={s.shows} /></li>)}
                </ul>
              </>
            )}
            <a href={s.lastUrl} target="_blank" rel="noopener noreferrer" className={`mt-3 inline-flex min-h-[44px] items-center gap-1.5 ${link}`}>
              <ExternalLink aria-hidden="true" className="h-4 w-4 flex-none" />{s.name} on setlist.fm
            </a>
          </div>
        </details>
      ))}

      {playlist && (
        <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
          {playlist.gone ? 'You deleted the playlist of this concert on Spotify.'
            : playlist.songs === 0 ? 'The playlist is empty yet.'
            : `${playlist.songs} ${playlist.songs === 1 ? 'song' : 'songs'} in your playlist, last changed on ${format(playlist.updatedAt * 1000, 'd MMMM')}.${can === 'make' ? ' When they start to play other songs, it follows.' : ''}`}
          {there && playlist.problem && can !== 'no' && ` The last look at it failed: ${playlist.problem}. ${can === 'make' ? 'The app tries again by itself.' : 'It stays as it is until you connect again.'}`}
        </p>
      )}
      {(there || can !== 'no') && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {there && <a href={playlist.url} target="_blank" rel="noopener noreferrer" className={blue}><ListMusic aria-hidden="true" className="h-4 w-4 flex-none" />Open the playlist</a>}
          {can === 'make' && (
            <button type="button" onClick={make} disabled={busy} className={there ? plain : blue}>
              {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 flex-none animate-spin motion-reduce:animate-none" /> : !there && <ListMusic aria-hidden="true" className="h-4 w-4 flex-none" />}
              {busy ? 'Looking for the songs…' : there ? 'Update it now' : playlist ? 'Make a new one' : 'Make a playlist on Spotify'}
            </button>
          )}
          {(can === 'connect' || can === 'reconnect') && <Link href="/settings?tab=spotify" className={plain}><ListMusic aria-hidden="true" className="h-4 w-4 flex-none" />{can === 'connect' ? 'Connect Spotify to make a playlist' : 'Connect Spotify again to make a playlist'}</Link>}
          {can === 'make' && followed > 0 && followed < all && (
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={everybody} disabled={busy} onChange={(e) => setEverybody(e.target.checked)} className="h-5 w-5 flex-none accent-blue-600" />
              Of all {all} performers, not only {followed === 1 ? 'the one' : `the ${followed}`} I follow
            </label>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">{error}</p>}
    </section>
  );
}

function Times({ times, shows }: { times: number; shows: number }) {
  return shows > 1 ? <span className="whitespace-nowrap text-gray-600 dark:text-gray-400">({times} of {shows} shows)</span> : null;
}
