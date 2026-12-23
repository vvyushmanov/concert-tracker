import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { getPlaylist, makePlaylist, type Made } from '@/lib/spotify/playlist';

export const dynamic = 'force-dynamic';

const STATUS: Record<Exclude<Made['kind'], 'ok'>, number> = { retry: 503, refused: 403, ended: 409, reconnect: 409, nobody: 422, nothing: 422, past: 422 };

/** Make the playlist of a concert in the user's Spotify, or bring it up to date (#182). `{ everybody }`: also of performers they don't follow. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const concertId = Number((await params).id) || 0;
  const everybody = (await request.json().catch(() => null))?.everybody === true;
  const made = await makePlaylist(userId, concertId, everybody);
  if (made.kind !== 'ok') return NextResponse.json({ error: made.kind, ...('detail' in made && { detail: made.detail }) }, { status: STATUS[made.kind] });
  return NextResponse.json(await getPlaylist(userId, concertId));
}
