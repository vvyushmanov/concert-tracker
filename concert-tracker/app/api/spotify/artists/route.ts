import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { searchSoon } from '@/lib/concertSearch/soon';
import { enrichUserMetadata } from '@/lib/metadataJobs';
import type { SpotifyAnswer } from '@/lib/spotify/api';
import { followFromSpotify, standing, type Wanted } from '@/lib/spotify/artists';
import { recountPlays } from '@/lib/spotify/count';
import { readPlaylists, readSource } from '@/lib/spotify/sources';

export const dynamic = 'force-dynamic';

const STATUS = { retry: 503, refused: 403, ended: 409 };
const failed = (answer: Exclude<SpotifyAnswer<unknown>, { kind: 'ok' }>) =>
  NextResponse.json({ error: answer.kind, detail: answer.detail, ...(answer.kind === 'retry' && { afterSeconds: answer.afterSeconds }) }, { status: STATUS[answer.kind] });

/**
 * One page of the user's artists on Spotify (#179): `?source=` (lib/spotify/sources.ts), and `&cursor=`,
 * the `next` of the page before. `?source=playlists`: their playlists.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const query = new URL(request.url).searchParams;
  const source = query.get('source') ?? '';
  const cursor = query.get('cursor');
  if (source === 'playlists') {
    const answer = await readPlaylists(userId, Math.max(0, Number(cursor) || 0));
    return answer.kind === 'ok' ? NextResponse.json(answer.value) : failed(answer);
  }
  const answer = await readSource(userId, source, cursor);
  if (!answer) return NextResponse.json({ error: 'No such source' }, { status: 400 });
  if (answer.kind !== 'ok') return failed(answer);
  const { items, next, total } = answer.value;
  const known = await standing(userId, items);
  return NextResponse.json({ items: items.map((artist, i) => ({ ...artist, ...known[i] })), next, total });
}

const isWanted = (a: any): a is Wanted =>
  typeof a?.name === 'string' && a.name.trim() !== '' && a.name.length <= 255 && typeof a.id === 'string' && /^([0-9A-Za-z]{22})?$/.test(a.id);

/** Follow them: `{ artists: [{ id, name }] }`, at most 500 at once. */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const artists: unknown = (await request.json().catch(() => null))?.artists;
  if (!Array.isArray(artists) || artists.length === 0 || artists.length > 500 || !artists.every(isWanted)) {
    return NextResponse.json({ error: 'artists: 1 to 500 of { id, name }' }, { status: 400 });
  }
  const { names, created } = await followFromSpotify(userId, artists.map(({ id, name }) => ({ id, name: name.trim() })));
  await recountPlays(userId).catch((e) => console.error(`[job=spotify] user ${userId}: not counted:`, e));
  if (created > 0) enrichUserMetadata(userId);
  void searchSoon();
  return NextResponse.json({ followed: names.length });
}
