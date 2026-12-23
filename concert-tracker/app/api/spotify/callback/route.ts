import { type NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { publicOrigin } from '@/lib/publicUrl';
import { CALLBACK, connect, spotifyApp } from '@/lib/spotify/account';
import { collectPlays } from '@/lib/spotify/collect';
import { recountPlays } from '@/lib/spotify/count';

export const dynamic = 'force-dynamic';

/** Back from Spotify (#165), with a code or with a no. The settings say how it ended. */
export async function GET(request: NextRequest) {
  const back = (how: 'connected' | 'denied' | 'refused' | 'failed') => {
    // Relative: behind the proxy this server doesn't know its own address.
    const response = new NextResponse(null, { status: 303, headers: { Location: `/settings?tab=spotify&spotify=${how}` } });
    response.cookies.set('spotify-state', '', { path: CALLBACK, maxAge: 0 });
    return response;
  };
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const query = request.nextUrl.searchParams;
  const state = request.cookies.get('spotify-state')?.value;
  if (!state || state !== query.get('state') || !state.startsWith(`${session.user.id}.`)) return back('failed');
  const code = query.get('code');
  if (!code) return back(query.get('error') === 'access_denied' ? 'denied' : 'failed');
  const app = await spotifyApp();
  if (!app) return back('failed');

  const userId = parseInt(session.user.id);
  const connected = await connect(userId, app, code, publicOrigin(request.headers) + CALLBACK);
  if (connected.kind !== 'ok') {
    console.warn(`[job=spotify] user ${userId}: not connected: ${connected.detail}`);
    return back(connected.kind === 'refused' ? 'refused' : 'failed');
  }
  // The connection stands, whatever comes of the first look.
  await collectPlays(userId).then(() => recountPlays(userId)).catch((e) => console.error(`[job=spotify] user ${userId} failed:`, e));
  return back('connected');
}
