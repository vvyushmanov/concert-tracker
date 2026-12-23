import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { disconnect, getSpotifyState, setCollecting } from '@/lib/spotify/account';
import { collectPlays } from '@/lib/spotify/collect';
import { recountPlays } from '@/lib/spotify/count';

export const dynamic = 'force-dynamic';

/** The user's connection to Spotify and what is stored from there (#165). */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getSpotifyState(parseInt(session.user.id)));
}

/** `{ collectPlays }`: count what they listen to, or stop. */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.collectPlays !== 'boolean') return NextResponse.json({ error: 'collectPlays (true or false) is required' }, { status: 400 });
  const userId = parseInt(session.user.id);
  await setCollecting(userId, body.collectPlays);
  if (body.collectPlays) {
    await collectPlays(userId);
    await recountPlays(userId);
  }
  return NextResponse.json(await getSpotifyState(userId));
}

/** Disconnect. `?data=1`: and delete everything that came from Spotify. */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  await disconnect(userId, { plays: new URL(request.url).searchParams.get('data') === '1' });
  return NextResponse.json(await getSpotifyState(userId));
}
