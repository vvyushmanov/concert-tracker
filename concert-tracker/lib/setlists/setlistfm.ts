/**
 * What setlist.fm knows of an artist's latest shows (#17), docs/SETLISTS.md. Only the artist's MBID is
 * sent. Server only.
 */
import type { Answer } from '@/lib/flights/sources';

export interface Show {
  /** Its day, midnight UTC. */
  at: number;
  place: string | null;
  url: string;
  /** In the order played, encores included; what came from tape is not. */
  songs: string[];
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** Null: not a setlist we can use. */
export function readShow(setlist: any): Show | null {
  const day = /^(\d\d)-(\d\d)-(\d{4})$/.exec(setlist?.eventDate);
  const url = text(setlist?.url);
  if (!day || !url?.startsWith('https://www.setlist.fm/')) return null;
  // The documentation has `set`, the answers `sets.set`
  const sets: any[] = setlist.sets?.set ?? setlist.set ?? [];
  const songs = (Array.isArray(sets) ? sets : []).flatMap((set) => (Array.isArray(set?.song) ? set.song : []))
    .filter((song: any) => song?.tape !== true).map((song: any) => text(song?.name)).filter((name: string | null): name is string => name !== null);
  const { city } = setlist.venue ?? {};
  const place = [text(city?.name), text(city?.country?.name)].filter(Boolean).join(', ');
  return { at: Date.UTC(Number(day[3]), Number(day[2]) - 1, Number(day[1])) / 1000, place: place.slice(0, 255) || null, url: url.slice(0, 500), songs };
}

/** Their 20 newest shows, also those without songs. */
export async function latestShows(key: string, mbid: string): Promise<Answer<Show[]>> {
  try {
    const r = await fetch(`${process.env.SETLISTFM_API_URL ?? 'https://api.setlist.fm'}/rest/1.0/artist/${mbid}/setlists?p=1`, {
      headers: { 'x-api-key': key, Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
    const body: any = await r.json().catch(() => null);
    if (r.status === 404 && body?.code === 404) return { kind: 'ok', value: [] }; // it knows no show of theirs
    const detail = `HTTP ${r.status}`;
    if (r.status === 401 || r.status === 403) return { kind: 'refused', status: r.status, detail };
    if (!r.ok) return { kind: 'retry', detail, ...(r.status === 429 && { afterSeconds: Number(r.headers.get('retry-after')) || 60 }) };
    if (!Array.isArray(body?.setlist)) return { kind: 'retry', detail: `${detail} without the expected data` };
    return { kind: 'ok', value: body.setlist.map(readShow).filter((show: Show | null): show is Show => show !== null) };
  } catch (e) {
    return { kind: 'retry', detail: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'connection error' };
  }
}
