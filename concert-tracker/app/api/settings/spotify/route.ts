import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { LAST_WAY_IN } from '@/lib/identities';
import { disconnect, getSpotifyState, setCollecting } from '@/lib/spotify/account';
import { compareFollows, setFollows } from '@/lib/spotify/follows';
import { enrichUserMetadata } from '@/lib/metadataJobs';
import { collectPlays } from '@/lib/spotify/collect';
import { recountPlays } from '@/lib/spotify/count';
import { readTop } from '@/lib/spotify/top';

export const dynamic = 'force-dynamic';

/** The user's connection to Spotify and what is stored from there (#165). */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json(await getSpotifyState(parseInt(session.user.id)));
}

/** The switches, any of them: `collectPlays` (count what they listen to), `pullFollows` and `pushFollows` (lib/spotify/follows.ts). */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const { collectPlays: collect, pullFollows: pull, pushFollows: push } = body ?? {};
  const given = [collect, pull, push].filter((on) => on !== undefined);
  if (given.length === 0 || !given.every((on) => typeof on === 'boolean')) {
    return NextResponse.json({ error: 'collectPlays, pullFollows or pushFollows (true or false) is required' }, { status: 400 });
  }
  const userId = parseInt(session.user.id);
  if (collect !== undefined) await setCollecting(userId, collect);
  if (pull !== undefined || push !== undefined) await setFollows(userId, { pull, push });
  // What was switched on is done at once, so that the answer shows how it went.
  if (collect) await collectPlays(userId);
  const compared = pull || push ? await compareFollows(userId) : null;
  if (compared && compared.created > 0) enrichUserMetadata(userId);
  if (collect || compared) await recountPlays(userId);
  if (collect) await readTop(userId);
  return NextResponse.json(await getSpotifyState(userId));
}

/** Disconnect. `?data=1`: and delete everything that came from Spotify. `&follows=1`: and the follows that did. */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const userId = parseInt(session.user.id);
  const query = new URL(request.url).searchParams;
  const gone = await disconnect(userId, { plays: query.get('data') === '1', follows: query.get('follows') === '1' });
  if (!gone) return NextResponse.json({ error: LAST_WAY_IN }, { status: 409 });
  return NextResponse.json(await getSpotifyState(userId));
}
